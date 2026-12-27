import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { GroupOrder } from '../src/models/GroupOrder';
import { GroupConfirmation } from '../src/models/GroupConfirmation';
import { Order } from '../src/models/Order';
import { Restaurant } from '../src/models/Restaurant';
import { Dish } from '../src/models/Dish';
import { Session } from '../src/models/Session';
import { User } from '../src/models/User';
import { loadAndValidateDataset, seedCatalog } from '../src/services/datasetService';

const app = createApp();
let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await connectDatabase(mongo.getUri());
  const dataset = await loadAndValidateDataset();
  await seedCatalog(dataset.data);
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Session.deleteMany({}), GroupOrder.deleteMany({}), GroupConfirmation.deleteMany({}), Order.deleteMany({})]);
});

afterAll(async () => {
  await Promise.all([Restaurant.deleteMany({}), Dish.deleteMany({})]);
  await disconnectDatabase();
  await mongo.stop();
});

async function tokenFor(overrides: Record<string, unknown> = {}) {
  const response = await request(app).post('/api/eval/token').send({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...overrides });
  return response.body.token as string;
}

describe('smart group ordering', () => {
  it('creates a shareable group, keeps member item ownership, and recalculates totals', async () => {
    const ownerToken = await tokenFor();
    const memberToken = await tokenFor({ budget: 800 });
    const created = await request(app).post('/api/group-orders').set('Authorization', 'Bearer ' + ownerToken).send({});
    expect(created.status).toBe(201);
    expect(created.body.shareToken).toEqual(expect.any(String));

    const shareToken = created.body.shareToken as string;
    const joined = await request(app).post('/api/group-orders/' + shareToken + '/join').set('Authorization', 'Bearer ' + memberToken).send({});
    expect(joined.status).toBe(200);
    expect(joined.body.group.members).toHaveLength(2);

    const firstAdd = await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + ownerToken).send({ dishId: 'D0001', quantity: 1 });
    expect(firstAdd.status).toBe(201);
    const secondAdd = await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + memberToken).send({ dishId: 'D0001', quantity: 2 });
    expect(secondAdd.status).toBe(201);
    expect(secondAdd.body.group.items).toHaveLength(2);
    expect(secondAdd.body.group.total).toBe(343 * 3);
    const reloaded = await request(app).get('/api/group-orders/' + shareToken).set('Authorization', 'Bearer ' + ownerToken).expect(200);
    expect(reloaded.body.group.id).toBe(created.body.groupId);
    expect(reloaded.body.group.items).toHaveLength(2);
    expect(reloaded.body.group.total).toBe(343 * 3);
    expect(secondAdd.body.group.items.map((item: any) => item.addedByName)).toHaveLength(2);

    const memberItem = secondAdd.body.group.items.find((item: any) => item.addedByUserId !== firstAdd.body.group.items[0].addedByUserId);
    const ownerItem = secondAdd.body.group.items.find((item: any) => item.addedByUserId === firstAdd.body.group.items[0].addedByUserId);
    const ownershipDenied = await request(app).delete('/api/group-orders/' + shareToken + '/items/' + ownerItem.itemId).set('Authorization', 'Bearer ' + memberToken);
    expect(ownershipDenied.status).toBe(403);
    const removed = await request(app).delete('/api/group-orders/' + shareToken + '/items/' + memberItem.itemId).set('Authorization', 'Bearer ' + memberToken);
    expect(removed.status).toBe(200);
    expect(removed.body.group.total).toBe(343);
  });

  it('rejects a dish that conflicts with a member and prevents non-members from viewing the cart', async () => {
    const ownerToken = await tokenFor();
    const memberToken = await tokenFor();
    const strangerToken = await tokenFor();
    const created = await request(app).post('/api/group-orders').set('Authorization', 'Bearer ' + ownerToken).send({});
    const shareToken = created.body.shareToken as string;
    await request(app).post('/api/group-orders/' + shareToken + '/join').set('Authorization', 'Bearer ' + memberToken).send({});
    await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + ownerToken).send({ dishId: 'D0001', quantity: 1 });

    const conflict = await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + memberToken).send({ dishId: 'D0002', quantity: 1 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error).toBe('GroupPolicyConflict');

    const denied = await request(app).get('/api/group-orders/' + shareToken).set('Authorization', 'Bearer ' + strangerToken);
    expect(denied.status).toBe(403);
    const compatible = await request(app).get('/api/group-orders/' + shareToken + '/compatible-restaurants').set('Authorization', 'Bearer ' + memberToken);
    expect(compatible.status).toBe(200);
    expect(compatible.body.restaurants).toEqual(expect.any(Array));
  });

  it('allows joining before the group makes its restaurant choice', async () => {
    const ownerToken = await tokenFor();
    const jainToken = await tokenFor({ diet: 'jain' });
    const created = await request(app).post('/api/group-orders').set('Authorization', 'Bearer ' + ownerToken).send({});
    const shareToken = created.body.shareToken as string;
    const rejected = await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + ownerToken).send({ dishId: 'D0002', quantity: 1 });
    expect(rejected.status).toBe(409);
    const joined = await request(app).post('/api/group-orders/' + shareToken + '/join').set('Authorization', 'Bearer ' + jainToken).send({});
    expect(joined.status).toBe(200);
  });

  it('previews and places one combined group order with a single-use confirmation', async () => {
    const ownerToken = await tokenFor();
    const memberToken = await tokenFor({ budget: 800 });
    await request(app).patch('/api/profile').set('Authorization', 'Bearer ' + ownerToken).send({
      address: { line1: 'MG Road', city: 'Bengaluru', lat: 12.9716, lng: 77.5946 },
    }).expect(200);
    const created = await request(app).post('/api/group-orders').set('Authorization', 'Bearer ' + ownerToken).send({});
    const shareToken = created.body.shareToken as string;
    await request(app).post('/api/group-orders/' + shareToken + '/join').set('Authorization', 'Bearer ' + memberToken).send({}).expect(200);
    await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + ownerToken).send({ dishId: 'D0001', quantity: 1 }).expect(201);
    await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + memberToken).send({ dishId: 'D0001', quantity: 2 }).expect(201);

    const preview = await request(app).post('/api/group-orders/' + shareToken + '/preview').set('Authorization', 'Bearer ' + ownerToken).send({}).expect(200);
    expect(preview.body.confirmationId).toMatch(/^cnf_[A-Za-z0-9_-]{43}$/);
    expect(preview.body.total).toBe(343 * 3);
    expect(preview.body.items).toHaveLength(2);
    const placed = await request(app).post('/api/group-orders/' + shareToken + '/place').set('Authorization', 'Bearer ' + ownerToken).send({ confirmationId: preview.body.confirmationId }).expect(201);
    expect(placed.body.order.status).toBe('PLACED');
    expect(placed.body.order.total).toBe(343 * 3);
    await request(app).post('/api/group-orders/' + shareToken + '/place').set('Authorization', 'Bearer ' + ownerToken).send({ confirmationId: preview.body.confirmationId }).expect(409);
  });

  it('invalidates a group preview when the shared cart changes', async () => {
    const ownerToken = await tokenFor();
    await request(app).patch('/api/profile').set('Authorization', 'Bearer ' + ownerToken).send({ address: { line1: 'MG Road', city: 'Bengaluru', lat: 12.9716, lng: 77.5946 } }).expect(200);
    const created = await request(app).post('/api/group-orders').set('Authorization', 'Bearer ' + ownerToken).send({});
    const shareToken = created.body.shareToken as string;
    await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + ownerToken).send({ dishId: 'D0001', quantity: 1 }).expect(201);
    const preview = await request(app).post('/api/group-orders/' + shareToken + '/preview').set('Authorization', 'Bearer ' + ownerToken).send({}).expect(200);
    await request(app).post('/api/group-orders/' + shareToken + '/items').set('Authorization', 'Bearer ' + ownerToken).send({ dishId: 'D0001', quantity: 1 }).expect(201);
    const placed = await request(app).post('/api/group-orders/' + shareToken + '/place').set('Authorization', 'Bearer ' + ownerToken).send({ confirmationId: preview.body.confirmationId });
    expect(placed.status).toBe(409);
    expect(placed.body.error).toBe('InvalidConfirmation');
  });
});
