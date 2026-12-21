import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../src/app';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { Cart } from '../src/models/Cart';
import { Confirmation } from '../src/models/Confirmation';
import { Order } from '../src/models/Order';
import { Session } from '../src/models/Session';
import { User } from '../src/models/User';
import { loadAndValidateDataset, seedCatalog } from '../src/services/datasetService';

const app = createApp();
let mongo: MongoMemoryReplSet;
let httpServer: http.Server;
let baseUrl: string;

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(mongo.getUri());
  const dataset = await loadAndValidateDataset();
  await seedCatalog(dataset.data);
  httpServer = await new Promise<http.Server>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
  const address = httpServer.address() as http.AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}/mcp`;
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Session.deleteMany({}), Cart.deleteMany({}), Confirmation.deleteMany({}), Order.deleteMany({})]);
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve()));
  await disconnectDatabase();
  await mongo.stop();
});

async function createUser(): Promise<string> {
  const response = await request(app).post('/api/eval/token').send({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
  const token = response.body.token as string;
  await request(app).patch('/api/profile').set('Authorization', `Bearer ${token}`).send({
    address: { label: 'Home', city: 'Bengaluru', lat: 13.04221, lng: 77.61355 },
  });
  return token;
}

async function connectClient(token: string): Promise<Client> {
  const client = new Client({ name: 'twiggy-stage5-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(baseUrl), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  }));
  return client;
}

describe('Stage 5 MCP server', () => {
  it('exposes all tools through a real Streamable HTTP MCP client', async () => {
    const client = await connectClient(await createUser());
    const tools = await client.listTools();
    expect(tools.tools.map((tool) => tool.name).sort()).toEqual([
      'add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart',
    ]);
    const search = await client.callTool({ name: 'search_restaurants', arguments: { city: 'Bengaluru', open_only: true } });
    expect(search.isError).not.toBe(true);
    expect((search.structuredContent as { restaurants: unknown[] }).restaurants.length).toBeGreaterThan(0);
    await client.close();
  });

  it('keeps sessions isolated and enforces the preview-confirmation flow', async () => {
    const token1 = await createUser();
    const token2 = await createUser();
    const client1 = await connectClient(token1);
    const client2 = await connectClient(token2);

    const added = await client1.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 2 } });
    expect(added.isError).not.toBe(true);
    const otherCart = await client2.callTool({ name: 'view_cart', arguments: {} });
    expect((otherCart.structuredContent as { cart: unknown }).cart).toBeNull();

    const preview = await client1.callTool({ name: 'preview_order', arguments: {} });
    const confirmationId = (preview.structuredContent as { confirmationId: string }).confirmationId;
    expect(confirmationId).toMatch(/^cnf_[A-Za-z0-9_-]{43}$/);
    const wrongUser = await client2.callTool({ name: 'place_order', arguments: { confirmation_id: confirmationId } });
    expect(wrongUser.isError).toBe(true);
    const placed = await client1.callTool({ name: 'place_order', arguments: { confirmation_id: confirmationId } });
    expect(placed.isError).not.toBe(true);
    const replay = await client1.callTool({ name: 'place_order', arguments: { confirmation_id: confirmationId } });
    expect(replay.isError).toBe(true);

    await client1.close();
    await client2.close();
  });

  it('rejects invalid bearer tokens and malformed tool input without leaking internals', async () => {
    const missing = await request(app).post('/mcp').send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    expect(missing.status).toBe(401);
    const malformed = await request(app).post('/mcp').set('Authorization', 'Bearer definitely-invalid').send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
    expect(malformed.status).toBe(401);

    const client = await connectClient(await createUser());
    const invalid = await client.callTool({ name: 'add_to_cart', arguments: { dish_id: 'D0001', quantity: 0 } });
    expect(invalid.isError).toBe(true);
    expect(JSON.stringify(invalid)).not.toContain('MongoServerError');
    await client.close();
  });
});
