import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { createApp } from '../src/app';
import { connectDatabase, disconnectDatabase, isDatabaseConnected } from '../src/config/database';
import { Session } from '../src/models/Session';
import { User } from '../src/models/User';

const app = createApp();
let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await connectDatabase(mongo.getUri());
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Session.deleteMany({})]);
});

afterAll(async () => {
  await disconnectDatabase();
  await mongo.stop();
});

describe('database foundation', () => {
  it('connects to MongoDB through the configured connection helper', () => {
    expect(isDatabaseConnected()).toBe(true);
    expect(mongoose.connection.readyState).toBe(1);
  });
});

describe('POST /api/eval/token', () => {
  it('creates a fresh isolated user and returns exactly a bearer token object', async () => {
    const payload = { diet: 'veg', allergens: [], city: 'Mumbai', budget: 500 };
    const first = await request(app).post('/api/eval/token').send(payload);
    const second = await request(app).post('/api/eval/token').send(payload);

    expect(first.status).toBe(200);
    expect(Object.keys(first.body)).toEqual(['token']);
    expect(first.body.token).toEqual(expect.any(String));
    expect(second.body.token).toEqual(expect.any(String));
    expect(second.body.token).not.toBe(first.body.token);
    expect(await User.countDocuments()).toBe(2);
  });

  it.each(['veg', 'jain', 'eggetarian', 'nonveg'])('accepts diet %s', async (diet) => {
    const response = await request(app).post('/api/eval/token').send({
      diet,
      allergens: ['peanut'],
      city: 'Bengaluru',
      budget: 500,
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ token: expect.any(String) });
  });

  it('rejects missing, unsupported, and extra input fields', async () => {
    const missing = await request(app).post('/api/eval/token').send({ diet: 'veg', city: 'Mumbai' });
    const unsupported = await request(app).post('/api/eval/token').send({
      diet: 'vegan', allergens: [], city: 'Mumbai', budget: 500,
    });
    const extra = await request(app).post('/api/eval/token').send({
      diet: 'veg', allergens: [], city: 'Mumbai', budget: 500, userId: 'attacker',
    });
    expect(missing.status).toBe(400);
    expect(unsupported.status).toBe(400);
    expect(extra.status).toBe(400);
    expect(await User.countDocuments()).toBe(0);
  });
});

describe('bearer authentication', () => {
  it('accepts a generated token for authenticated profile access', async () => {
    const tokenResponse = await request(app).post('/api/eval/token').send({
      diet: 'jain', allergens: ['gluten'], city: 'Delhi', budget: 700,
    });
    const response = await request(app).get('/api/auth/me')
      .set('Authorization', `Bearer ${tokenResponse.body.token}`);

    expect(response.status).toBe(200);
    expect(response.body.user).toMatchObject({
      diet: 'jain', allergens: ['gluten'], city: 'Delhi', defaultBudget: 700,
    });
    expect(response.body.user.address).toBeUndefined();
  });

  it.each([undefined, 'Basic not-a-bearer', 'Bearer invalid-token'])('rejects invalid authorization: %s', async (authorization) => {
    const testRequest = request(app).get('/api/auth/me');
    if (authorization) testRequest.set('Authorization', authorization);
    const response = await testRequest;
    expect(response.status).toBe(401);
  });

  it('supports profile creation and update through signup and the protected profile route', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'user@example.com', password: 'a-strong-password-123', name: 'A User',
      diet: 'eggetarian', allergens: [], city: 'Pune', budget: 900,
      address: { label: 'Home', city: 'Pune', lat: 18.5204, lng: 73.8567 },
    });
    expect(signup.status).toBe(201);

    const update = await request(app).patch('/api/profile')
      .set('Authorization', `Bearer ${signup.body.token}`)
      .send({ diet: 'nonveg', budget: 1200 });
    expect(update.status).toBe(200);
    expect(update.body.user).toMatchObject({ diet: 'nonveg', defaultBudget: 1200, city: 'Pune' });
    expect(update.body.user.address).toMatchObject({ lat: 18.5204, lng: 73.8567 });

    const freshRead = await request(app).get('/api/auth/me')
      .set('Authorization', `Bearer ${signup.body.token}`);
    expect(freshRead.status).toBe(200);
    expect(freshRead.headers['cache-control']).toBe('no-store');
    expect(freshRead.body.user).toMatchObject({
      name: 'A User', city: 'Pune', diet: 'nonveg', allergens: [], defaultBudget: 1200,
      address: { city: 'Pune', lat: 18.5204, lng: 73.8567 },
    });

    const persisted = await User.findById(freshRead.body.user.id).lean();
    expect(persisted).toMatchObject({
      name: 'A User', city: 'Pune', diet: 'nonveg', allergens: [], defaultBudget: 1200,
      address: { city: 'Pune', lat: 18.5204, lng: 73.8567 },
    });
  });

  it('accepts every editable profile field and preserves fields omitted by each partial update', async () => {
    const signup = await request(app).post('/api/auth/signup').send({
      email: 'all-fields@example.com', password: 'a-strong-password-123', name: 'Initial Name',
      diet: 'veg', allergens: [], city: 'Pune', budget: 500,
      address: { label: 'Home', line1: 'Initial address', city: 'Pune', lat: 18.5204, lng: 73.8567 },
    });
    const auth = { Authorization: `Bearer ${signup.body.token}` };
    const updates = [
      { name: 'Updated Name' },
      { city: 'Mumbai' },
      { diet: 'jain' },
      { allergens: ['peanut', 'dairy'] },
      { foodPreferences: ['South Indian', 'Desserts'] },
      { budget: 300 },
      { address: { label: 'Home', line1: 'Ghatkopar East', city: 'Mumbai', lat: 19.086, lng: 72.908 } },
    ];
    for (const payload of updates) {
      const response = await request(app).patch('/api/profile').set(auth).send(payload);
      expect(response.status, JSON.stringify(payload)).toBe(200);
    }
    const fresh = await request(app).get('/api/auth/me').set(auth);
    expect(fresh.body.user).toMatchObject({
      name: 'Updated Name', city: 'Mumbai', diet: 'jain', allergens: ['peanut', 'dairy'],
      foodPreferences: ['South Indian', 'Desserts'], defaultBudget: 300,
      address: { line1: 'Ghatkopar East', city: 'Mumbai', lat: 19.086, lng: 72.908 },
    });
  });
});
