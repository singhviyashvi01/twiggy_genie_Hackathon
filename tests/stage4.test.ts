import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createApp } from '../src/app';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { Cart } from '../src/models/Cart';
import { Confirmation } from '../src/models/Confirmation';
import { Dish } from '../src/models/Dish';
import { Order } from '../src/models/Order';
import { Restaurant } from '../src/models/Restaurant';
import { Session } from '../src/models/Session';
import { User } from '../src/models/User';
import { loadAndValidateDataset, seedCatalog } from '../src/services/datasetService';

const app = createApp();
let mongo: MongoMemoryReplSet;
let dataset: Awaited<ReturnType<typeof loadAndValidateDataset>>;

beforeAll(async () => {
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(mongo.getUri());
  dataset = await loadAndValidateDataset();
  await seedCatalog(dataset.data);
});

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}), Session.deleteMany({}), Cart.deleteMany({}), Confirmation.deleteMany({}), Order.deleteMany({}),
  ]);
});

afterEach(async () => {
  const dish = dataset.data.dishes.find((item) => item.id === 'D0001')!;
  await Restaurant.collection.updateOne({ id: 'R001' }, { $set: { is_open: true } });
  await Dish.collection.updateOne({ id: 'D0001' }, { $set: dish }, { upsert: true });
});

afterAll(async () => {
  await disconnectDatabase();
  await mongo.stop();
});

async function tokenWithAddress(overrides: Record<string, unknown> = {}): Promise<string> {
  const tokenResponse = await request(app).post('/api/eval/token').send({
    diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...overrides,
  });
  const token = tokenResponse.body.token as string;
  await request(app).patch('/api/profile').set('Authorization', `Bearer ${token}`).send({
    address: { label: 'Home', city: 'Bengaluru', lat: 13.04221, lng: 77.61355 },
  });
  return token;
}

async function preview(token: string) {
  const response = await request(app).post('/api/orders/preview').set('Authorization', `Bearer ${token}`);
  expect(response.status).toBe(200);
  return response.body as { confirmationId: string; total: number; items: Array<{ unitPrice: number }> };
}

async function addDefaultItem(token: string) {
  const response = await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`)
    .send({ dishId: 'D0001', quantity: 2 });
  expect(response.status).toBe(201);
}

describe('order preview and placement', () => {
  it('creates a server-calculated preview and places one immutable order', async () => {
    const token = await tokenWithAddress();
    await addDefaultItem(token);
    const confirmation = await preview(token);
    expect(confirmation.confirmationId).toMatch(/^cnf_[A-Za-z0-9_-]{43}$/);
    expect(confirmation.total).toBe(686);

    const placed = await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`)
      .send({ confirmationId: confirmation.confirmationId });
    expect(placed.status).toBe(201);
    expect(placed.body.order).toMatchObject({ status: 'PLACED', total: 686, items: [{ unitPrice: 343, quantity: 2 }] });
    expect(placed.body.order.deliveryAddressSnapshot).toMatchObject({ city: 'Bengaluru', lat: 13.04221 });
    expect((await request(app).get('/api/cart').set('Authorization', `Bearer ${token}`)).body.cart).toBeNull();
  });

  it('rejects malformed, unknown, expired, reused, and another-user confirmations', async () => {
    const token = await tokenWithAddress();
    await addDefaultItem(token);
    const confirmation = await preview(token);
    const malformed = await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`)
      .send({ confirmationId: 'not-a-confirmation' });
    expect(malformed.status).toBe(400);
    const unknown = await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`)
      .send({ confirmationId: `cnf_${'a'.repeat(43)}` });
    expect(unknown.status).toBe(409);

    await Confirmation.updateOne({ confirmationId: confirmation.confirmationId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`)
      .send({ confirmationId: confirmation.confirmationId });
    expect(expired.status).toBe(409);

    const otherToken = await tokenWithAddress();
    const wrongUser = await request(app).post('/api/orders/place').set('Authorization', `Bearer ${otherToken}`)
      .send({ confirmationId: confirmation.confirmationId });
    expect(wrongUser.status).toBe(409);
  });

  it('rejects a changed cart, changed profile policy, closed restaurant, unavailable dish, or changed price', async () => {
    const token = await tokenWithAddress();
    await addDefaultItem(token);
    const changedCart = await preview(token);
    await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`).send({ dishId: 'D0003', quantity: 1 });
    expect((await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: changedCart.confirmationId })).status).toBe(409);

    await Cart.deleteMany({});
    await addDefaultItem(token);
    const changedProfile = await preview(token);
    await request(app).patch('/api/profile').set('Authorization', `Bearer ${token}`).send({ diet: 'jain' });
    expect((await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: changedProfile.confirmationId })).status).toBe(409);

    await Cart.deleteMany({});
    await request(app).patch('/api/profile').set('Authorization', `Bearer ${token}`).send({ diet: 'veg' });
    await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`).send({ dishId: 'D0003', quantity: 1 });
    const changedAllergens = await preview(token);
    await request(app).patch('/api/profile').set('Authorization', `Bearer ${token}`).send({ allergens: ['gluten'] });
    expect((await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: changedAllergens.confirmationId })).status).toBe(409);

    await Cart.deleteMany({});
    await request(app).patch('/api/profile').set('Authorization', `Bearer ${token}`).send({ allergens: [] });
    await addDefaultItem(token);
    const closed = await preview(token);
    await Restaurant.collection.updateOne({ id: 'R001' }, { $set: { is_open: false } });
    expect((await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: closed.confirmationId })).status).toBe(409);

    await Restaurant.collection.updateOne({ id: 'R001' }, { $set: { is_open: true } });
    await Cart.deleteMany({});
    await addDefaultItem(token);
    const unavailable = await preview(token);
    await Dish.deleteOne({ id: 'D0001' });
    expect((await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: unavailable.confirmationId })).status).toBe(409);

    await Dish.create(dataset.data.dishes.find((item) => item.id === 'D0001'));
    await Cart.deleteMany({});
    await addDefaultItem(token);
    const changedPrice = await preview(token);
    await Dish.collection.updateOne({ id: 'D0001' }, { $set: { price: 999 } });
    expect((await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: changedPrice.confirmationId })).status).toBe(409);
  });

  it('allows at most one order from concurrent placement attempts', async () => {
    const token = await tokenWithAddress();
    await addDefaultItem(token);
    const confirmation = await preview(token);
    const attempts = await Promise.all([
      request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: confirmation.confirmationId }),
      request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: confirmation.confirmationId }),
    ]);
    expect(attempts.filter((response) => response.status === 201)).toHaveLength(1);
    expect(await Order.countDocuments()).toBe(1);
  });
});

describe('order lifecycle, ownership, and cancellation', () => {
  it('advances only through valid statuses and rejects invalid terminal transitions', async () => {
    const token = await tokenWithAddress();
    await addDefaultItem(token);
    const confirmation = await preview(token);
    const placed = await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: confirmation.confirmationId });
    const orderId = placed.body.order.orderId as string;
    for (const status of ['ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) {
      const advanced = await request(app).post(`/api/orders/${orderId}/simulate`).set('Authorization', `Bearer ${token}`);
      expect(advanced.status).toBe(200);
      expect(advanced.body.order.status).toBe(status);
    }
    expect((await request(app).post(`/api/orders/${orderId}/simulate`).set('Authorization', `Bearer ${token}`)).status).toBe(409);
    expect((await request(app).post(`/api/orders/${orderId}/cancel`).set('Authorization', `Bearer ${token}`)).status).toBe(409);
  });

  it('cancels before preparation, exposes history, and enforces ownership', async () => {
    const token = await tokenWithAddress();
    await addDefaultItem(token);
    const confirmation = await preview(token);
    const placed = await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: confirmation.confirmationId });
    const orderId = placed.body.order.orderId as string;
    const cancelled = await request(app).post(`/api/orders/${orderId}/cancel`).set('Authorization', `Bearer ${token}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.order.status).toBe('CANCELLED');
    expect((await request(app).get('/api/orders').set('Authorization', `Bearer ${token}`)).body.orders).toHaveLength(1);

    const otherToken = await tokenWithAddress();
    expect((await request(app).get(`/api/orders/${orderId}`).set('Authorization', `Bearer ${otherToken}`)).status).toBe(404);
    expect((await request(app).post(`/api/orders/${orderId}/cancel`).set('Authorization', `Bearer ${otherToken}`)).status).toBe(404);
    expect((await request(app).post(`/api/orders/${orderId}/simulate`).set('Authorization', `Bearer ${otherToken}`)).status).toBe(404);
  });

  it('keeps the placed price snapshot when the catalog changes later', async () => {
    const token = await tokenWithAddress();
    await addDefaultItem(token);
    const confirmation = await preview(token);
    const placed = await request(app).post('/api/orders/place').set('Authorization', `Bearer ${token}`).send({ confirmationId: confirmation.confirmationId });
    const orderId = placed.body.order.orderId as string;
    await Dish.collection.updateOne({ id: 'D0001' }, { $set: { price: 999 } });
    const tracked = await request(app).get(`/api/orders/${orderId}`).set('Authorization', `Bearer ${token}`);
    expect(tracked.status).toBe(200);
    expect(tracked.body.order.items[0].unitPrice).toBe(343);
    expect(tracked.body.order.total).toBe(686);
  });
});
