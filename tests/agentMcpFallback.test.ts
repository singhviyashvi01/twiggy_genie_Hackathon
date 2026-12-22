import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AgentService, applyCatalogConstraints, explicitBudgetFromMessage, explicitDishQueryFromMessage, explicitEtaLimitFromMessage, extractStructuredToolData, filterMenuForPresentation, formatAuthoritativeMenu, formatAuthoritativeSearch, rankSearchResults } from '../src/agent/agentService';
import type { LlmProvider } from '../src/agent/llmProvider';

describe('agent MCP availability boundary', () => {
  it('formats filtered Chaat Hub 1 menu fields from the dataset without LLM-owned values', () => {
    const dishes = JSON.parse(readFileSync('dataset/dishes.json', 'utf8'))
      .filter((dish: { restaurant_id: string; id: string }) => dish.restaurant_id === 'R001'
        && ['D0011', 'D0023', 'D0009', 'D0017'].includes(dish.id));
    const filtered = filterMenuForPresentation({ restaurant: { name: 'Chaat Hub 1' }, dishes }, {
      id: 'u', email: 'u@example.com', city: 'Mumbai', diet: 'veg', allergens: [], defaultBudget: 500,
    }, 'Show these dishes');
    const output = formatAuthoritativeMenu(filtered.menu, filtered.omittedUnverifiable);
    expect(output).toContain('Idli Sambar (Combo) (ID: D0011) — ₹343');
    expect(output).toContain('Lemon Rice (Combo) (ID: D0023) — ₹228');
    expect(output).toContain('Rava Upma (Regular) (ID: D0009) — ₹228');
    expect(output).toContain('Medu Vada (Regular) (ID: D0017) — ₹286');
    expect(output).toContain('ingredient-level allergen safety is not guaranteed');
    expect(output).toContain('Recorded allergens: peanut.');
  });

  it('filters the R001 menu before presentation by diet, budget and allergens', () => {
    const dishes = JSON.parse(readFileSync('dataset/dishes.json', 'utf8'))
      .filter((dish: { restaurant_id: string; id: string }) => dish.restaurant_id === 'R001'
        && ['D0011', 'D0023', 'D0009', 'D0017'].includes(dish.id));
    const filtered = filterMenuForPresentation({ restaurant: { name: 'Chaat Hub 1' }, dishes }, {
      id: 'u', email: 'u@example.com', city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], defaultBudget: 100,
    }, 'Show options under ₹300');
    expect(filtered.menu.dishes?.map((dish) => dish.id)).toEqual(['D0009', 'D0017']);
    expect(formatAuthoritativeMenu(filtered.menu, filtered.omittedUnverifiable)).not.toContain('D0011');
    expect(formatAuthoritativeMenu(filtered.menu, filtered.omittedUnverifiable)).not.toContain('D0023');
  });

  it('presents only verified restaurant records and keeps discovery available without an address', () => {
    const restaurants = JSON.parse(readFileSync('dataset/restaurants.json', 'utf8'))
      .filter((restaurant: { id: string }) => ['R001', 'R002'].includes(restaurant.id))
      .map((restaurant: any) => ({
        restaurant: {
          id: restaurant.id, name: restaurant.name, city: restaurant.city, cuisine: restaurant.cuisine,
          rating: restaurant.rating, is_open: restaurant.is_open, price_band: restaurant.price_band, description: restaurant.description,
        },
        eta: { etaMinutes: null, blockingIssue: 'A saved delivery address with valid coordinates is required for ETA' },
      }));
    const output = formatAuthoritativeSearch({ restaurants });
    expect(output).toContain('Chaat Hub 1 (ID: R001)');
    expect(output).toContain('Dosa Express 2 (ID: R002)');
    expect(output).toContain('ETA unavailable');
    expect(output).not.toContain('cooked fresh');
  });

  it('presents joined dish IDs and prices from structured search results', () => {
    const output = formatAuthoritativeSearch({ restaurants: [{
      restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Bengaluru', cuisine: 'South Indian', rating: 4.7, is_open: true, price_band: 2 },
      eta: { etaMinutes: null },
      dishes: [{ id: 'D0009', name: 'Rava Upma (Regular)', price: 228, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.2 }],
    }] });
    expect(output).toContain('Rava Upma (Regular) (ID: D0009) ₹228');
  });

  it('ranks verified results according to dish, restaurant, and two-level intent', () => {
    const results = [
      {
        restaurant: { id: 'restaurant-a', name: 'A', city: 'Mumbai', cuisine: 'Chinese', rating: 4.2, is_open: true, price_band: 2 },
        dishes: [{ id: 'dish-a', name: 'A dish', price: 200, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.9 }],
      },
      {
        restaurant: { id: 'restaurant-b', name: 'B', city: 'Mumbai', cuisine: 'Chinese', rating: 4.8, is_open: true, price_band: 2 },
        dishes: [{ id: 'dish-b', name: 'B dish', price: 200, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.1 }],
      },
    ] as any;
    expect(rankSearchResults(results, 'highest-rated dish')[0].dishes[0].id).toBe('dish-a');
    expect(rankSearchResults(results, 'highest-rated restaurant')[0].restaurant.id).toBe('restaurant-b');
    expect(rankSearchResults(results, 'highest-rated dish at the best-rated restaurant')[0].restaurant.id).toBe('restaurant-b');
    expect(formatAuthoritativeSearch({ restaurants: results }, false, 'best food')).toContain('restaurant rating first');
  });

  it('keeps text-only MCP JSON responses authoritative', () => {
    const payload = {
      restaurants: [{
        restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Bengaluru', cuisine: 'South Indian', rating: 4.7, is_open: true, price_band: 2 },
        eta: { etaMinutes: null },
        dishes: [{ id: 'D0009', name: 'Rava Upma (Regular)', price: 228, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.2 }],
      }],
    };
    const result = { content: [{ type: 'text', text: JSON.stringify(payload) }] };
    expect(extractStructuredToolData(result)).toEqual(payload);
    expect(formatAuthoritativeSearch(extractStructuredToolData(result))).toContain('Chaat Hub 1 (ID: R001)');
  });

  it('applies the latest message diet, spice and explicit budget to dataset dishes', () => {
    const dishes = JSON.parse(readFileSync('dataset/dishes.json', 'utf8'))
      .filter((dish: { restaurant_id: string }) => dish.restaurant_id === 'R002');
    const filtered = filterMenuForPresentation({ restaurant: { name: 'Dosa Express 2' }, dishes }, {
      id: 'spicy-user', email: 'spicy@example.com', city: 'Bengaluru', diet: 'nonveg', allergens: [], defaultBudget: 100,
    }, 'Find spicy vegetarian dishes under ₹300');
    expect(filtered.menu.dishes?.length).toBeGreaterThan(0);
    expect(filtered.menu.dishes?.every((dish) => dish.price as number <= 300
      && dish.veg_type === 'veg' && (dish.spice_level as number) >= 4)).toBe(true);
  });

  it('never presents unknown ingredient safety as a dairy-free match', () => {
    const dishes = JSON.parse(readFileSync('dataset/dishes.json', 'utf8'))
      .filter((dish: { restaurant_id: string; id: string }) => dish.restaurant_id === 'R001'
        && ['D0011', 'D0023', 'D0009', 'D0017'].includes(dish.id));
    const filtered = filterMenuForPresentation({ restaurant: { name: 'Chaat Hub 1' }, dishes }, {
      id: 'dairy-user', email: 'dairy@example.com', city: 'Mumbai', diet: 'veg', allergens: [], defaultBudget: 500,
    }, 'Show dairy-free options');
    const output = formatAuthoritativeMenu(filtered.menu, filtered.omittedUnverifiable);
    expect(filtered.menu.dishes).toEqual([]);
    expect(filtered.omittedUnverifiable).toBe(true);
    expect(output).toContain('insufficient ingredient data');
    expect(output).toContain('Would you like to see other options');
    expect(output).not.toContain('D0011');
    expect(output).not.toContain('D0023');
    expect(output).not.toContain('D0009');
    expect(output).not.toContain('D0017');
  });

  it('extracts the latest explicit rupee budget instead of using a profile default', () => {
    expect(explicitBudgetFromMessage('Find spicy vegetarian food under ₹300')).toBe(300);
    expect(explicitBudgetFromMessage('Keep it under Rs. 1,250')).toBe(1250);
    expect(explicitBudgetFromMessage('Find dinner')).toBeUndefined();
  });

  it('extracts an ETA limit without confusing a rupee budget for minutes', () => {
    expect(explicitEtaLimitFromMessage('Find food under ₹300')).toBeUndefined();
    expect(explicitEtaLimitFromMessage('Find Jain food that arrives within 30 minutes')).toBe(30);
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find food under ₹300 and arrive within 30 minutes', {
      id: 'eta-user', email: 'eta@example.com', city: 'Mumbai', diet: 'veg', allergens: [], defaultBudget: 100,
    })).toMatchObject({ max_price: 300, max_eta_minutes: 30 });
  });

  it('extracts a named dish without turning generic food requests into dish queries', () => {
    expect(explicitDishQueryFromMessage('Find Mysore Masala Dosa under ₹400')).toBe('Mysore Masala Dosa');
    expect(explicitDishQueryFromMessage('Show me the dish called Mysore Masala Dosa')).toBe('Mysore Masala Dosa');
    expect(explicitDishQueryFromMessage('Find me something spicy under ₹300')).toBeUndefined();
  });

  it('explains a database dish conflict instead of substituting an unrelated dish', () => {
    const output = formatAuthoritativeSearch({
      restaurants: [],
      incompatible_dishes: [{
        restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Bengaluru' },
        dish: { id: 'D0001', name: 'Mysore Masala Dosa', price: 343 },
        reasons: ['Dish is not Jain-friendly'],
      }],
    });
    expect(output).toContain('Mysore Masala Dosa');
    expect(output).toContain('not Jain-friendly');
    expect(output).toContain('I have not substituted another dish');
  });

  it('keeps plain Jain spicy searches at the highest available moderate level', () => {
    const user = {
      id: 'jain-spice-user', email: 'jain-spice@example.com', city: 'Mumbai', diet: 'veg' as const,
      allergens: [], defaultBudget: 100,
    };
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find me something spicy but Jain-friendly under ₹400', user))
      .toMatchObject({ diet: 'jain', max_price: 400, min_spice: 3 });
  });

  it('injects profile and latest-message constraints into every catalog tool call', () => {
    const user = {
      id: 'constraints-user', email: 'constraints@example.com', city: 'Mumbai', diet: 'veg' as const,
      allergens: ['peanut'], defaultBudget: 100,
    };
    expect(applyCatalogConstraints('search_restaurants', { cuisine: 'Chinese' }, 'Find spicy vegetarian food in Bengaluru under ₹300', user))
      .toMatchObject({ city: 'Bengaluru', diet: 'veg', max_price: 300, min_spice: 4, exclude_allergens: ['peanut'] });
    expect(applyCatalogConstraints('get_menu', { restaurant_id: 'R002' }, 'Show Jain dishes without dairy under ₹450', user))
      .toMatchObject({ diet: 'jain', max_price: 450, exclude_allergens: ['peanut', 'dairy'] });
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find vegan Chinese food in Mumbai', {
      ...user, diet: 'nonveg',
    })).toMatchObject({ diet: 'veg', cuisine: 'Chinese', city: 'Mumbai' });
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find mild vegetarian food under ₹250', user))
      .toMatchObject({ diet: 'veg', max_price: 250, max_spice: 2 });
  });
  it('answers ordinary conversation when MCP is unavailable without inventing food facts', async () => {
    let toolCount = -1;
    const conversationalProvider: LlmProvider = {
      configured: true,
      complete: async (_messages, tools) => {
        toolCount = tools.length;
        return { provider: 'test', message: { role: 'assistant', content: 'Hello! I can help with food once the food tools are available.' } };
      },
    };
    const service = new AgentService(conversationalProvider);
    const reply = await service.chat({
      id: 'user_mcp_down', email: 'mcp-down@example.com', city: 'Mumbai', diet: 'veg', allergens: [], defaultBudget: 500,
    }, 'http://127.0.0.1:1/mcp', 'not-used', 'Hello Twiggy');
    expect(reply.reply).toContain('food tools are available');
    expect(toolCount).toBe(0);
    expect(reply.activities).toEqual([]);
  });

  it('replaces the conversation profile context when the saved profile changes', async () => {
    const seen: string[] = [];
    const provider: LlmProvider = {
      configured: true,
      complete: async (messages) => {
        seen.push(messages[0]?.content ?? '');
        return { provider: 'test', message: { role: 'assistant', content: 'Okay.' } };
      },
    };
    const service = new AgentService(provider);
    const first = await service.chat({
      id: 'profile-user', email: 'profile@example.com', city: 'Mumbai', diet: 'veg', allergens: ['peanuts'], defaultBudget: 500,
    }, 'http://127.0.0.1:1/mcp', 'not-used', 'Hello');
    await service.chat({
      id: 'profile-user', email: 'profile@example.com', city: 'Mumbai', diet: 'jain', allergens: ['peanuts'], defaultBudget: 500,
    }, 'http://127.0.0.1:1/mcp', 'not-used', 'Find dinner', first.conversationId);
    expect(seen[0]).toContain('"diet":"veg"');
    expect(seen[1]).toContain('"diet":"jain"');
  });
});
