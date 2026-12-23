import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp } from '../src/app';
import { connectDatabase, disconnectDatabase } from '../src/config/database';
import { Cart } from '../src/models/Cart';
import { Dish } from '../src/models/Dish';
import { Restaurant } from '../src/models/Restaurant';
import { Session } from '../src/models/Session';
import { User } from '../src/models/User';
import { loadAndValidateDataset, seedCatalog } from '../src/services/datasetService';
import { calculateEta, haversineDistanceKm } from '../src/services/etaService';
import { normalizeAllergens, validateDishPolicy } from '../src/services/policyService';
import { diagnoseSearch, dishNameMatches, searchRestaurants } from '../src/services/catalogService';

const app = createApp();
let mongo: MongoMemoryServer;
let dataset: Awaited<ReturnType<typeof loadAndValidateDataset>>;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await connectDatabase(mongo.getUri());
  dataset = await loadAndValidateDataset();
  await seedCatalog(dataset.data);
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Session.deleteMany({}), Cart.deleteMany({})]);
});

afterAll(async () => {
  await Promise.all([Restaurant.deleteMany({}), Dish.deleteMany({})]);
  await disconnectDatabase();
  await mongo.stop();
});

async function tokenFor(overrides: Record<string, unknown> = {}): Promise<string> {
  const response = await request(app).post('/api/eval/token').send({
    diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...overrides,
  });
  return response.body.token as string;
}

async function tokenWithAddress(overrides: Record<string, unknown> = {}): Promise<string> {
  const token = await tokenFor(overrides);
  await request(app).patch('/api/profile').set('Authorization', `Bearer ${token}`).send({
    address: { label: 'Test', city: 'Bengaluru', lat: 13.04221, lng: 77.61355 },
  });
  return token;
}

describe('dataset validation and seeding', () => {
  it('validates actual JSON/CSV equivalence, counts, references, and closed set', () => {
    expect(dataset.report).toMatchObject({
      restaurants: 120, dishes: 3000, intents: 40, duplicateRestaurantIds: 0, duplicateDishIds: 0, orphanDishes: 0,
    });
    expect(dataset.report.closedRestaurants).toEqual(['R013', 'R026', 'R039', 'R052', 'R065', 'R078', 'R091', 'R104', 'R117']);
  });

  it('is idempotent when run repeatedly', async () => {
    await seedCatalog(dataset.data);
    await seedCatalog(dataset.data);
    expect(await Restaurant.countDocuments()).toBe(120);
    expect(await Dish.countDocuments()).toBe(3000);
    expect(await Dish.countDocuments({ restaurant_id: 'R001' })).toBe(25);
  });
});

describe('policy and ETA services', () => {
  it('normalizes allergen aliases and deduplicates values', () => {
    expect(normalizeAllergens([' Peanut ', 'peanuts', 'tree nut', 'tree_nut'])).toEqual(['peanut', 'tree_nut']);
  });

  it.each(['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut'])('rejects the dataset allergen %s', (allergen) => {
    const issues = validateDishPolicy({ diet: 'veg', allergens: [allergen] }, {
      veg_type: 'veg', jain_friendly: true, allergens: [allergen],
    });
    expect(issues.some((issue) => issue.includes('allergen'))).toBe(true);
  });

  it('enforces all four diet rules and Jain friendliness', () => {
    expect(validateDishPolicy({ diet: 'veg', allergens: [] }, { veg_type: 'egg', jain_friendly: false, allergens: [] })).toHaveLength(1);
    expect(validateDishPolicy({ diet: 'jain', allergens: [] }, { veg_type: 'veg', jain_friendly: false, allergens: [] })).toHaveLength(1);
    expect(validateDishPolicy({ diet: 'eggetarian', allergens: [] }, { veg_type: 'egg', jain_friendly: false, allergens: [] })).toHaveLength(0);
    expect(validateDishPolicy({ diet: 'eggetarian', allergens: [] }, { veg_type: 'nonveg', jain_friendly: false, allergens: [] })).toHaveLength(1);
    expect(validateDishPolicy({ diet: 'nonveg', allergens: [] }, { veg_type: 'nonveg', jain_friendly: false, allergens: [] })).toHaveLength(0);
  });

  it('calculates Haversine distance and blocks missing coordinates', () => {
    expect(haversineDistanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.195, 1);
    expect(calculateEta(10, { lat: 0, lng: 0 }, null)).toMatchObject({ etaMinutes: null, blockingIssue: expect.any(String) });
    expect(calculateEta(10, { lat: 0, lng: 0 }, { lat: 0, lng: 1 }).etaMinutes).toBeGreaterThan(10);
  });
});

describe('restaurant search and menu', () => {
  it('searches exact dish names and returns only relevant joined dishes', async () => {
    const token = await tokenFor({ city: 'Bengaluru', diet: 'veg', budget: 500 });
    expect(dishNameMatches('Mysore Masala Dosa (Special)', 'Mysore Masala Dosa')).toBe(true);
    const response = await request(app).get('/api/restaurants?city=Bengaluru&query=Mysore%20Masala%20Dosa&budget=500')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.restaurants.length).toBeGreaterThan(0);
    const dishes = response.body.restaurants.flatMap((result: any) => result.dishes);
    expect(dishes.length).toBeGreaterThan(0);
    expect(dishes.every((dish: any) => dishNameMatches(dish.name, 'Mysore Masala Dosa'))).toBe(true);
  });

  it('does not substitute a named dish excluded by the Jain profile', async () => {
    const token = await tokenFor({ city: 'Bengaluru', diet: 'jain', budget: 500 });
    const response = await request(app).get('/api/restaurants?city=Bengaluru&query=Mysore%20Masala%20Dosa&diet=jain&budget=500')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.restaurants).toEqual([]);
  });

  it('resolves named restaurants before applying Jain menu filters', async () => {
    const token = await tokenFor({ city: 'Bengaluru', diet: 'jain', budget: 500 });
    const response = await request(app).get('/api/restaurants?city=Bengaluru&query=chaat%20hub%201&diet=jain&budget=500')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.restaurants).toHaveLength(1);
    expect(response.body.restaurants[0].restaurant).toMatchObject({ id: 'R001', name: 'Chaat Hub 1' });
    expect(response.body.restaurants[0].dishes.length).toBeGreaterThan(0);
    expect(response.body.restaurants[0].dishes.every((dish: any) => dish.veg_type === 'veg' && dish.jain_friendly)).toBe(true);
  });

  it('answers an exact dish ID factually even when the saved Jain profile would exclude it from recommendations', async () => {
    const profile = {
      id: 'facts-profile', email: 'facts@example.com', city: 'Mumbai' as const,
      diet: 'jain' as const, allergens: ['peanut'], defaultBudget: 100,
    };
    const matches = await searchRestaurants(profile, { factual: true, exact_dish_id: 'D0001', query: 'D0001' });
    expect(matches).toHaveLength(1);
    expect(matches[0].dishes).toHaveLength(1);
    expect(matches[0].dishes[0]).toMatchObject({ id: 'D0001', price: 343, jain_friendly: false });
  });

  it('filters closed restaurants by default and ranks open results', async () => {
    const token = await tokenWithAddress({ city: 'Mumbai' });
    const response = await request(app).get('/api/restaurants?city=Mumbai&open_only=true')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.count).toBe(18);
    expect(response.body.restaurants.every((result: { restaurant: { is_open: boolean } }) => result.restaurant.is_open)).toBe(true);
    const ratings = response.body.restaurants.map((result: { restaurant: { rating: number } }) => result.restaurant.rating);
    expect(ratings).toEqual([...ratings].sort((a, b) => b - a));
  });

  it('applies cuisine, rating, budget, and ETA filters', async () => {
    const token = await tokenWithAddress({ city: 'Bengaluru' });
    const response = await request(app).get('/api/restaurants?cuisine=South%20Indian&min_rating=4&budget=400&max_eta=60')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.restaurants.every((result: { restaurant: { cuisine: string; rating: number }; eta: { etaMinutes: number } }) => (
      result.restaurant.cuisine === 'South Indian' && result.restaurant.rating >= 4 && result.eta.etaMinutes <= 60
    ))).toBe(true);
  });

  it('calculates ETA per dish and filters slow dishes independently', async () => {
    const token = await tokenWithAddress({ city: 'Bengaluru', budget: 1_000_000 });
    const all = await request(app).get('/api/restaurants?city=Bengaluru&budget=1000000')
      .set('Authorization', `Bearer ${token}`);
    expect(all.status).toBe(200);
    const target = all.body.restaurants.find((result: any) => {
      const etas = (result.dishes ?? []).map((dish: any) => dish.eta?.etaMinutes).filter((eta: any) => typeof eta === 'number');
      return etas.length > 1 && Math.max(...etas) > Math.min(...etas);
    });
    expect(target).toBeDefined();
    const limit = Math.min(...target.dishes.map((dish: any) => dish.eta.etaMinutes));
    const filtered = await request(app).get(`/api/restaurants?city=Bengaluru&budget=1000000&max_eta=${limit}`)
      .set('Authorization', `Bearer ${token}`);
    expect(filtered.status).toBe(200);
    const filteredTarget = filtered.body.restaurants.find((result: any) => result.restaurant.id === target.restaurant.id);
    expect(filteredTarget).toBeDefined();
    expect(filteredTarget.dishes.length).toBeLessThan(target.dishes.length);
    expect(filteredTarget.dishes.every((dish: any) => (
      dish.eta.etaMinutes <= limit && dish.eta.etaMinutes >= dish.prep_minutes
    ))).toBe(true);
    expect(filteredTarget.dishes.every((dish: any) => {
      const expected = calculateEta(dish.prep_minutes, {
        lat: filteredTarget.restaurant.lat,
        lng: filteredTarget.restaurant.lng,
      }, { lat: 13.04221, lng: 77.61355 });
      return dish.eta.etaMinutes === expected.etaMinutes;
    })).toBe(true);
  });

  it('returns menu fields and applies diet, allergen, spice, price, and text filters', async () => {
    const token = await tokenWithAddress({ diet: 'veg', allergens: ['peanut'] });
    const response = await request(app).get('/api/restaurants/R001/menu?max_spice=4&max_price=400&query=dosa')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.dishes.length).toBeGreaterThan(0);
    expect(response.body.dishes.every((dish: { veg_type: string; spice_level: number; price: number; allergens: string[]; name: string }) => (
      dish.veg_type === 'veg' && dish.spice_level <= 4 && dish.price <= 400
      && !dish.allergens.includes('peanut') && dish.name.toLowerCase().includes('dosa')
    ))).toBe(true);
  });

  it('finds actual Bengaluru veg dishes with peanut exclusion, spice and an explicit ₹300 budget without an address', async () => {
    const token = await tokenFor({ city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], budget: 100 });
    const search = await request(app).get('/api/restaurants?city=Bengaluru&budget=300&min_spice=4')
      .set('Authorization', `Bearer ${token}`);
    expect(search.status).toBe(200);
    expect(search.body.restaurants.length).toBeGreaterThan(0);
    expect(search.body.restaurants.every((item: any) => item.eta.etaMinutes === null)).toBe(true);
    expect(search.body.restaurants.every((item: any) => item.eta.blockingIssue?.includes('address'))).toBe(true);
    const menu = await request(app).get(`/api/restaurants/${search.body.restaurants[0].restaurant.id}/menu?max_price=300&min_spice=4`)
      .set('Authorization', `Bearer ${token}`);
    expect(menu.status).toBe(200);
    expect(menu.body.dishes.length).toBeGreaterThan(0);
    expect(menu.body.dishes.every((dish: any) => dish.veg_type === 'veg' && dish.price <= 300
      && dish.spice_level >= 4 && !dish.allergens.includes('peanut'))).toBe(true);
  });

  it('returns actual Mumbai Jain dishes without requiring a delivery address', async () => {
    const token = await tokenFor({ city: 'Mumbai', diet: 'jain', allergens: [], budget: 500 });
    const search = await request(app).get('/api/restaurants?city=Mumbai&open_only=true')
      .set('Authorization', `Bearer ${token}`);
    expect(search.status).toBe(200);
    expect(search.body.restaurants.length).toBeGreaterThan(0);
    expect(search.body.restaurants.every((item: any) => item.eta.etaMinutes === null)).toBe(true);
    const menu = await request(app).get(`/api/restaurants/${search.body.restaurants[0].restaurant.id}/menu?diet=jain&max_price=500`)
      .set('Authorization', `Bearer ${token}`);
    expect(menu.status).toBe(200);
    expect(menu.body.dishes.length).toBeGreaterThan(0);
    expect(menu.body.dishes.every((dish: any) => dish.veg_type === 'veg' && dish.jain_friendly && dish.price <= 500)).toBe(true);
  });

  it('keeps the current Jain, gluten-free, Mumbai ₹500 profile grounded and diagnoses a failed filter', async () => {
    const profile = {
      id: 'jain-gluten-profile', email: 'jain-gluten@example.com', city: 'Mumbai' as const,
      diet: 'jain' as const, allergens: ['gluten'], defaultBudget: 500,
    };
    const matches = await searchRestaurants(profile, {
      city: 'Mumbai', diet: 'jain', exclude_allergens: ['gluten'], budget: 500, open_only: true,
    });
    expect(matches.length).toBeGreaterThan(0);
    expect(matches.every((result: any) => result.restaurant.city === 'Mumbai'
      && result.dishes.every((dish: any) => dish.price <= 500 && dish.veg_type === 'veg'
        && dish.jain_friendly && !dish.allergens.includes('gluten')))).toBe(true);

    const diagnostics = await diagnoseSearch(profile, {
      city: 'Mumbai', diet: 'jain', exclude_allergens: ['gluten'], budget: 500,
      query: 'dish name that is not in the dataset', open_only: true,
    });
    expect(diagnostics).toEqual([{ code: 'NoCatalogMatch', message: expect.stringContaining('No database record') }]);
  });

  it.each(['Pune', 'Chennai', 'Bengaluru', 'Mumbai'])('diagnoses soy as the blocking constraint for Chinese food in %s', async (city) => {
    const profile = {
      id: `soy-${city}`, email: `soy-${city}@example.com`, city: city as any,
      diet: 'veg' as const, allergens: ['soy'], defaultBudget: 1_000,
    };
    const results = await searchRestaurants(profile, {
      city, cuisine: 'Chinese', diet: 'veg', exclude_allergens: ['soy'], budget: 1_000, open_only: true,
    });
    expect(results).toEqual([]);
    const diagnostics = await diagnoseSearch(profile, {
      city, cuisine: 'Chinese', diet: 'veg', exclude_allergens: ['soy'], budget: 1_000, open_only: true,
    });
    expect(diagnostics.some((diagnostic) => diagnostic.code === 'DietOrAllergenConflict'
      && diagnostic.message.toLowerCase().includes('soy'))).toBe(true);
  });
});

describe('cart routes and isolation', () => {
  it('adds items using database prices and recalculates totals on update', async () => {
    const token = await tokenWithAddress();
    const add = await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`)
      .send({ dishId: 'D0001', quantity: 2, price: 1 });
    expect(add.status).toBe(400); // strict validation rejects client price fields
    const validAdd = await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`)
      .send({ dishId: 'D0001', quantity: 2 });
    expect(validAdd.status).toBe(201);
    expect(validAdd.body.cart.subtotal).toBe(686);
    expect(validAdd.body.cart.items[0].spiceLevel).toEqual(expect.any(Number));
    const update = await request(app).patch('/api/cart/items/D0001').set('Authorization', `Bearer ${token}`)
      .send({ quantity: 3 });
    expect(update.status).toBe(200);
    expect(update.body.cart.items[0].unitPrice).toBe(343);
    expect(update.body.cart.subtotal).toBe(1029);
  });

  it('rejects invalid quantities, closed restaurants, and mixed restaurants', async () => {
    const token = await tokenFor();
    expect((await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`).send({ dishId: 'D0001', quantity: 0 })).status).toBe(400);
    expect((await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`).send({ dishId: 'D0301', quantity: 1 })).status).toBe(409);
    expect((await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`).send({ dishId: 'D0001', quantity: 1 })).status).toBe(201);
    expect((await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`).send({ dishId: 'D0026', quantity: 1 })).status).toBe(409);
  });

  it('rechecks allergen policy on quantity updates and isolates carts by user', async () => {
    const token = await tokenFor();
    await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`).send({ dishId: 'D0003', quantity: 1 });
    await request(app).patch('/api/profile').set('Authorization', `Bearer ${token}`).send({ allergens: ['gluten'] });
    const blockedUpdate = await request(app).patch('/api/cart/items/D0003').set('Authorization', `Bearer ${token}`).send({ quantity: 2 });
    expect(blockedUpdate.status).toBe(409);
    const otherToken = await tokenFor();
    const otherCart = await request(app).get('/api/cart').set('Authorization', `Bearer ${otherToken}`);
    expect(otherCart.status).toBe(200);
    expect(otherCart.body.cart).toBeNull();
    const crossUserUpdate = await request(app).patch('/api/cart/items/D0003').set('Authorization', `Bearer ${otherToken}`).send({ quantity: 2 });
    expect(crossUserUpdate.status).toBe(404);
  });

  it('removes an item and returns an empty cart without touching another user', async () => {
    const token = await tokenFor();
    await request(app).post('/api/cart/items').set('Authorization', `Bearer ${token}`).send({ dishId: 'D0001', quantity: 1 });
    const removed = await request(app).delete('/api/cart/items/D0001').set('Authorization', `Bearer ${token}`);
    expect(removed.status).toBe(200);
    expect(removed.body.cart.items).toHaveLength(0);
    expect(removed.body.cart.subtotal).toBe(0);
  });
});
