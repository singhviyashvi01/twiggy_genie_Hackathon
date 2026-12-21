import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { Restaurant } from '../models/Restaurant';
import { Dish } from '../models/Dish';

const restaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/), name: z.string(), city: z.string(), cuisine: z.string(), description: z.string(),
  lat: z.number().finite().min(-90).max(90), lng: z.number().finite().min(-180).max(180), rating: z.number().finite().min(0).max(5),
  open_hours: z.string(), is_open: z.boolean(), price_band: z.number().int().min(1).max(4),
}).strict();

const dishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/), restaurant_id: z.string().regex(/^R\d{3}$/), name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']), jain_friendly: z.boolean(), spice_level: z.number().int().min(0).max(5),
  allergens: z.array(z.string()), price: z.number().finite().min(0), prep_minutes: z.number().int().min(0),
  rating: z.number().finite().min(0).max(5),
}).strict();

export type SeedRestaurant = z.infer<typeof restaurantSchema>;
export type SeedDish = z.infer<typeof dishSchema>;
export interface DatasetContents { restaurants: SeedRestaurant[]; dishes: SeedDish[]; intents: unknown[] }
export interface DatasetReport { restaurants: number; dishes: number; intents: number; duplicateRestaurantIds: number; duplicateDishIds: number; orphanDishes: number; closedRestaurants: string[] }

export class DatasetValidationError extends Error {
  constructor(message: string) { super(message); this.name = 'DatasetValidationError'; }
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { field += '"'; index += 1; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) {
      row.push(field); field = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field); field = '';
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
    } else field += char;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

function csvRecords(text: string): Record<string, string>[] {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new DatasetValidationError('CSV is empty');
  const [headers, ...data] = rows;
  return data.map((values, rowIndex) => {
    if (values.length !== headers.length) throw new DatasetValidationError(`CSV row ${rowIndex + 2} has ${values.length} fields; expected ${headers.length}`);
    return Object.fromEntries(headers.map((header, index) => [header, values[index]]));
  });
}

function restaurantsFromCsv(text: string[]): SeedRestaurant[] {
  return csvRecords(text.join('')).map((row) => ({
    id: row.id, name: row.name, city: row.city, cuisine: row.cuisine, description: row.description,
    lat: Number(row.lat), lng: Number(row.lng), rating: Number(row.rating), open_hours: row.open_hours,
    is_open: row.is_open === 'True', price_band: Number(row.price_band),
  }));
}

function dishesFromCsv(text: string): SeedDish[] {
  return csvRecords(text).map((row) => ({
    id: row.id, restaurant_id: row.restaurant_id, name: row.name, veg_type: row.veg_type as SeedDish['veg_type'],
    jain_friendly: row.jain_friendly === 'True', spice_level: Number(row.spice_level),
    allergens: row.allergens ? row.allergens.split(';') : [], price: Number(row.price),
    prep_minutes: Number(row.prep_minutes), rating: Number(row.rating),
  }));
}

function duplicateCount<T extends { id: string }>(records: T[]): number {
  return records.length - new Set(records.map((record) => record.id)).size;
}

function canonical(value: unknown): string { return JSON.stringify(value); }

function compareRecords<T extends { id: string }>(kind: string, jsonRecords: T[], csvRecordsInput: T[]): void {
  if (jsonRecords.length !== csvRecordsInput.length) throw new DatasetValidationError(`${kind} JSON/CSV count mismatch: ${jsonRecords.length} vs ${csvRecordsInput.length}`);
  const csvById = new Map(csvRecordsInput.map((record) => [record.id, record]));
  for (const jsonRecord of jsonRecords) {
    const csvRecord = csvById.get(jsonRecord.id);
    if (!csvRecord || canonical(jsonRecord) !== canonical(csvRecord)) {
      throw new DatasetValidationError(`${kind} JSON/CSV mismatch for ${jsonRecord.id}`);
    }
  }
}

export async function loadAndValidateDataset(datasetDir = path.resolve(process.cwd(), 'dataset')): Promise<{ data: DatasetContents; report: DatasetReport }> {
  const [restaurantsJson, dishesJson, intentsJson, restaurantsCsv, dishesCsv] = await Promise.all([
    readFile(path.join(datasetDir, 'restaurants.json'), 'utf8'), readFile(path.join(datasetDir, 'dishes.json'), 'utf8'),
    readFile(path.join(datasetDir, 'intents.json'), 'utf8'), readFile(path.join(datasetDir, 'restaurants.csv'), 'utf8'), readFile(path.join(datasetDir, 'dishes.csv'), 'utf8'),
  ]);
  const restaurants = JSON.parse(restaurantsJson) as unknown[];
  const dishes = JSON.parse(dishesJson) as unknown[];
  const intents = JSON.parse(intentsJson) as unknown[];
  const typedRestaurants = restaurants.map((record) => restaurantSchema.parse(record));
  const typedDishes = dishes.map((record) => dishSchema.parse(record));
  const csvRestaurants = restaurantsFromCsv(restaurantsCsv.split(/(?<=\n)/));
  const csvDishes = dishesFromCsv(dishesCsv);
  compareRecords('Restaurant', typedRestaurants, csvRestaurants);
  compareRecords('Dish', typedDishes, csvDishes);
  if (typedRestaurants.length !== 120) throw new DatasetValidationError(`Expected 120 restaurants, found ${typedRestaurants.length}`);
  if (typedDishes.length !== 3000) throw new DatasetValidationError(`Expected 3000 dishes, found ${typedDishes.length}`);
  if (intents.length !== 40) throw new DatasetValidationError(`Expected 40 intents, found ${intents.length}`);
  const duplicateRestaurantIds = duplicateCount(typedRestaurants);
  const duplicateDishIds = duplicateCount(typedDishes);
  if (duplicateRestaurantIds > 0 || duplicateDishIds > 0) throw new DatasetValidationError('Duplicate catalog IDs detected');
  const restaurantIds = new Set(typedRestaurants.map((restaurant) => restaurant.id));
  const orphanDishes = typedDishes.filter((dish) => !restaurantIds.has(dish.restaurant_id)).length;
  if (orphanDishes > 0) throw new DatasetValidationError(`${orphanDishes} orphan dishes detected`);
  const counts = new Map<string, number>();
  for (const dish of typedDishes) counts.set(dish.restaurant_id, (counts.get(dish.restaurant_id) ?? 0) + 1);
  const wrongDishCounts = [...counts.entries()].filter(([, count]) => count !== 25);
  if (wrongDishCounts.length > 0) throw new DatasetValidationError(`Expected 25 dishes per restaurant; invalid: ${JSON.stringify(wrongDishCounts)}`);
  const closedRestaurants = typedRestaurants.filter((restaurant) => !restaurant.is_open).map((restaurant) => restaurant.id).sort();
  const expectedClosed = ['R013', 'R026', 'R039', 'R052', 'R065', 'R078', 'R091', 'R104', 'R117'];
  if (canonical(closedRestaurants) !== canonical(expectedClosed)) throw new DatasetValidationError(`Closed restaurant set mismatch: ${closedRestaurants.join(', ')}`);
  return { data: { restaurants: typedRestaurants, dishes: typedDishes, intents }, report: { restaurants: typedRestaurants.length, dishes: typedDishes.length, intents: intents.length, duplicateRestaurantIds, duplicateDishIds, orphanDishes, closedRestaurants } };
}

export async function seedCatalog(data: DatasetContents): Promise<void> {
  const restaurantIds = data.restaurants.map((restaurant) => restaurant.id);
  const dishIds = data.dishes.map((dish) => dish.id);
  await Restaurant.deleteMany({ id: { $nin: restaurantIds } });
  await Dish.deleteMany({ id: { $nin: dishIds } });
  await Restaurant.bulkWrite(data.restaurants.map((restaurant) => ({ updateOne: { filter: { id: restaurant.id }, update: { $set: restaurant }, upsert: true } })));
  await Dish.bulkWrite(data.dishes.map((dish) => ({ updateOne: { filter: { id: dish.id }, update: { $set: dish }, upsert: true } })));
}
