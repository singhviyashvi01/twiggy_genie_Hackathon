import { describe, expect, it } from 'vitest';
import { selectMealDishes } from '../frontend/src/mealPlanner';
import { Dish } from '../frontend/src/api';

const dish = (id: string, price: number, rating = 4, spice_level = 2): Dish => ({
  id, name: id, veg_type: 'veg', jain_friendly: true, allergens: [], price, prep_minutes: 10, spice_level, rating,
});

describe('Build My Perfect Meal selection', () => {
  it('returns only supplied dishes and keeps the complete combination within budget', () => {
    const result = selectMealDishes([dish('D1', 180), dish('D2', 170), dish('D3', 260)], 400, 2, 'discover', false);
    expect(result.map(item => item.id)).toEqual(expect.arrayContaining(['D1', 'D2']));
    expect(result.reduce((total, item) => total + item.price, 0)).toBeLessThanOrEqual(400);
    expect(result).toHaveLength(2);
  });

  it('falls back to a valid single dish when the requested multi-dish meal cannot fit', () => {
    const result = selectMealDishes([dish('D1', 450), dish('D2', 550)], 500, 2, 'beloved', false);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('D1');
  });

  it('uses spice as a ranking preference without bypassing the supplied budget', () => {
    const result = selectMealDishes([dish('mild', 150, 4.8, 1), dish('hot', 200, 4.2, 5)], 200, 1, 'discover', true);
    expect(result[0].id).toBe('hot');
    expect(result[0].price).toBeLessThanOrEqual(200);
  });
});
