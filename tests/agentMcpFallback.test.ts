import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentService, applyCatalogConstraints, classifyAgentIntent, dietPreferenceConflicts, explicitBudgetFromMessage, explicitDishIdFromMessage, explicitDishQueryFromMessage, explicitEtaLimitFromMessage, extractStructuredToolData, filterMenuForPresentation, formatAuthoritativeMenu, formatAuthoritativeSearch, formatProfileFacts, hasMutationIntent, isCatalogDiscoveryRequest, isContextualCatalogFollowUp, isExplicitConfirmation, isLessSpicyRequest, isQuantityUpdateRequest, quantityUpdateFromMessage, isRestaurantScopedFollowUp, isVagueSearchIntent, mergeCatalogRequest, mergeClarifiedCatalogRequest, multiDishConstraintsFromMessage, profileFactFieldsFromMessage, profileUpdateFromMessage, providerConversationStart, rankSearchResults, referencedRestaurantIndex, searchEntityForMessage } from '../src/agent/agentService';
import { dishNameMatches, restaurantNameMatches } from '../src/services/catalogService';
import type { LlmProvider } from '../src/agent/llmProvider';

describe('agent MCP availability boundary', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('does not begin provider context in the middle of a tool exchange', () => {
    const messages = [
      { role: 'system' as const, content: 'system' },
      { role: 'user' as const, content: 'first' },
      { role: 'assistant' as const, content: null, tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'search_restaurants', arguments: '{}' } }] },
      { role: 'tool' as const, name: 'search_restaurants', tool_call_id: 'c1', content: '{}' },
      { role: 'assistant' as const, content: 'done' },
      { role: 'user' as const, content: 'second' },
      { role: 'assistant' as const, content: null, tool_calls: [{ id: 'c2', type: 'function' as const, function: { name: 'view_cart', arguments: '{}' } }] },
      { role: 'tool' as const, name: 'view_cart', tool_call_id: 'c2', content: '{}' },
      { role: 'user' as const, content: 'third' },
      { role: 'assistant' as const, content: 'third response' },
      { role: 'user' as const, content: 'fourth' },
      { role: 'assistant' as const, content: 'fourth response' },
      { role: 'user' as const, content: 'fifth' },
      { role: 'assistant' as const, content: 'fifth response' },
    ];
    const start = providerConversationStart(messages);
    expect(messages[start].role).toBe('user');
    expect(messages[start].content).toBe('second');
  });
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
    expect(output).toContain('- Rava Upma (Regular) — ₹228 (ID: D0009)');
  });

  it('describes Jain restaurant results by compatible dish count, not as entirely Jain restaurants', () => {
    const output = formatAuthoritativeSearch({ restaurants: [{
      restaurant: { id: 'R001', name: 'Verified Place', city: 'Mumbai', cuisine: 'South Indian', rating: 4.7, is_open: true, price_band: 2 },
      eta: { etaMinutes: 24 },
      dishes: [
        { id: 'D1', name: 'Jain dish', price: 200, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.2 },
      ],
    }] }, false, 'Find Jain restaurants', {
      id: 'jain-display-user', email: 'jain-display@example.com', city: 'Mumbai', diet: 'jain', allergens: ['peanut'], defaultBudget: 500,
    });
    expect(output).toContain('1 Jain-compatible dish');
    expect(output).toContain('dish-level; not an entirely Jain restaurant classification');
  });

  it('keeps restaurant discovery at the restaurant entity level even when MCP joins dishes', () => {
    const value = { restaurants: [{
      restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Mumbai', cuisine: 'South Indian', rating: 4.7, is_open: true, price_band: 2 },
      eta: { etaMinutes: 24 },
      dishes: [{ id: 'D0009', name: 'Rava Upma (Regular)', price: 228, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.2 }],
    }] };
    expect(searchEntityForMessage('Find restaurants in Mumbai')).toBe('restaurant');
    expect(classifyAgentIntent('Find restaurants in Mumbai')).toBe('recommendation');
    const output = formatAuthoritativeSearch(value, false, 'Find restaurants in Mumbai');
    expect(output).toContain('## Verified restaurants');
    expect(output).toContain('Chaat Hub 1 (ID: R001)');
    expect(output).not.toContain('Rava Upma (Regular)');
  });

  it('groups dish recommendations under each restaurant without repeating restaurant details', () => {
    const output = formatAuthoritativeSearch({ restaurants: [
      {
        restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Mumbai', cuisine: 'South Indian', rating: 4.7, is_open: true, price_band: 2 },
        dishes: [
          { id: 'D0009', name: 'Rava Upma (Regular)', price: 228, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.2 },
          { id: 'D0017', name: 'Medu Vada (Regular)', price: 286, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.4 },
        ],
      },
    ] }, false, 'Find dishes under ₹300');
    expect(searchEntityForMessage('Find dishes under ₹300')).toBe('dish');
    expect(output.match(/### Chaat Hub 1/g)).toHaveLength(1);
    expect(output).toContain('- Rava Upma (Regular) — ₹228');
    expect(output).toContain('- Medu Vada (Regular) — ₹286');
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

  it('applies price, ETA, and multi-criterion ranking in the order stated by the user', () => {
    const results = [
      {
        restaurant: { id: 'expensive', name: 'Expensive', city: 'Mumbai', cuisine: 'Indian', rating: 4.9, is_open: true, price_band: 3 },
        eta: { etaMinutes: 35 },
        dishes: [{ id: 'expensive-dish', name: 'Expensive dish', price: 400, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.2 }],
      },
      {
        restaurant: { id: 'cheap', name: 'Cheap', city: 'Mumbai', cuisine: 'Indian', rating: 4.5, is_open: true, price_band: 1 },
        eta: { etaMinutes: 20 },
        dishes: [{ id: 'cheap-dish', name: 'Cheap dish', price: 100, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.1 }],
      },
    ] as any;
    expect(rankSearchResults(results, 'cheapest food')[0].restaurant.id).toBe('cheap');
    expect(rankSearchResults(results, 'fastest delivery')[0].restaurant.id).toBe('cheap');
    expect(rankSearchResults(results, 'best-rated and cheap food')[0].restaurant.id).toBe('expensive');
    expect(rankSearchResults(results, 'cheap and highest-rated food')[0].restaurant.id).toBe('cheap');
  });

  it('formats a bounded, conversational dish shortlist with database-backed reasons', () => {
    const output = formatAuthoritativeSearch({ restaurants: [{
      restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Mumbai', cuisine: 'South Indian', rating: 4.7, is_open: true, price_band: 2 },
      dishes: [{ id: 'D0009', name: 'Rava Upma (Regular)', price: 228, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.2 }],
    }] }, false, 'cheapest vegetarian food under ₹300', {
      id: 'u', email: 'u@example.com', city: 'Mumbai', diet: 'veg', allergens: [], defaultBudget: 500,
    });
    expect(output).toContain('- Rava Upma (Regular) — ₹228');
    expect(output).toContain('Chaat Hub 1 (ID: R001) · Rating 4.7/5');
    expect(output).toContain('Reason:');
    expect(output).not.toContain('description');
  });

  it('explains verified constraint blockers and keeps true zero-result searches distinct', () => {
    const blocked = formatAuthoritativeSearch({
      restaurants: [],
      diagnostics: [{ code: 'MissingDeliveryAddress', message: 'A saved delivery address with valid coordinates is required for ETA' }],
    });
    expect(blocked).toContain('database candidates');
    expect(blocked).toContain('Select and save a delivery address');
    expect(formatAuthoritativeSearch({
      restaurants: [], diagnostics: [{ code: 'NoCatalogMatch', message: 'No database record matched the requested dish and catalog filters' }],
    })).toBe('No matching restaurants were returned by the database.');
  });

  it('asks one clarification question for vague search intent instead of claiming no results', () => {
    const user = { id: 'vague-user', email: 'vague@example.com', city: 'Mumbai', diet: 'veg' as const, allergens: [], defaultBudget: 500 };
    expect(isVagueSearchIntent('Find me some food')).toBe(true);
    expect(isVagueSearchIntent('Something nice')).toBe(true);
    expect(isVagueSearchIntent('Find me some food', user)).toBe(true);
    expect(isVagueSearchIntent('Find me some food', { city: '' }, 'Find food in Mumbai')).toBe(true);
    expect(formatAuthoritativeSearch({ restaurants: [], diagnostics: [{ code: 'NoCatalogMatch', message: 'No database record matched' }] }, false, 'Find me some food', { ...user, city: '' }))
      .toBe('What should I optimize for first—city, cuisine, diet/allergens, budget, or delivery time?');
    expect(mergeClarifiedCatalogRequest('Find food under ₹300 within 30 minutes', 'Mumbai'))
      .toBe('Find food under ₹300 within 30 minutes\nMumbai');
    expect(applyCatalogConstraints('search_restaurants', {}, mergeClarifiedCatalogRequest('Find food under ₹300 within 30 minutes', 'Mumbai'), {
      ...user, city: 'Bengaluru',
    })).toMatchObject({ city: 'Mumbai', max_price: 300, max_eta_minutes: 30 });
  });

  it('searches actionable nearby restaurants using the saved city and diet without optional clarification', () => {
    const user = { city: 'Mumbai' };
    expect(isVagueSearchIntent('Search nearby restaurants, it must be veg', user)).toBe(false);
    expect(isVagueSearchIntent('Search nearby restaurants', user)).toBe(false);
    expect(isVagueSearchIntent('Find restaurants', { city: '' }, 'Earlier search in Mumbai')).toBe(false);
    expect(isVagueSearchIntent('Find me some food', { city: 'Mumbai' })).toBe(true);
  });

  it('explains missing profile data and constraint-specific search failures', () => {
    const incompleteUser = { id: 'incomplete-user', email: 'incomplete@example.com', city: '', diet: 'veg' as const, allergens: [], defaultBudget: 500 };
    expect(formatAuthoritativeSearch({ restaurants: [], diagnostics: [{ code: 'MissingProfileInformation', message: 'I need your city before I can filter food safely.' }] }, false, 'Find food', incompleteUser))
      .toContain('Please provide only that information');

    const cuisine = formatAuthoritativeSearch({ restaurants: [], diagnostics: [{ code: 'CuisineRestriction', message: 'No Seafood restaurants matched in Mumbai.' }] }, false, 'Find seafood', incompleteUser);
    expect(cuisine).toContain('Try another cuisine or city');
    expect(cuisine).not.toContain('No matching restaurants were returned');

    const spice = formatAuthoritativeSearch({ restaurants: [], diagnostics: [{ code: 'SpiceRestriction', message: 'Dish has spice level 2, below the requested minimum of 4' }] }, false, 'Find very spicy food', incompleteUser);
    expect(spice).toContain('Relax the spice requirement');
  });

  it('describes a genuine zero-result search as a complete database search', () => {
    const user = { id: 'zero-user', email: 'zero@example.com', city: 'Mumbai', diet: 'veg' as const, allergens: [], defaultBudget: 500 };
    const output = formatAuthoritativeSearch({ restaurants: [], diagnostics: [{ code: 'NoCatalogMatch', message: 'No database record matched the requested dish and catalog filters' }] }, false, 'Find purple ramen', user);
    expect(output).toContain('searched the complete verified catalog');
    expect(output).toContain('relaxing one constraint');
  });

  it('applies the current Jain, gluten-free, Mumbai and ₹500 profile without inventing optional filters', () => {
    const profile = { id: 'jain-gluten-user', email: 'jain-gluten@example.com', city: 'Mumbai', diet: 'jain' as const, allergens: ['gluten'], defaultBudget: 500 };
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find me food', profile)).toMatchObject({
      city: 'Mumbai', diet: 'jain', exclude_allergens: ['gluten'], max_price: 500,
    });
    const withoutOptionalFields = applyCatalogConstraints('search_restaurants', {}, 'Find food', {
      ...profile, city: '', diet: undefined as never, allergens: [], defaultBudget: undefined as never,
    });
    expect(withoutOptionalFields).not.toHaveProperty('city');
    expect(withoutOptionalFields).not.toHaveProperty('diet');
    expect(withoutOptionalFields).not.toHaveProperty('exclude_allergens');
    expect(withoutOptionalFields).not.toHaveProperty('max_price');
  });

  it('enforces a strictly lower spice level for swap recommendations', () => {
    const user = { id: 'swap-user', email: 'swap@example.com', city: 'Mumbai', diet: 'veg' as const, allergens: [], defaultBudget: 500 };
    expect(isLessSpicyRequest('Swap this for something less spicy')).toBe(true);
    expect(applyCatalogConstraints('search_restaurants', {}, 'Swap this for something less spicy', user, 4).max_spice).toBe(3);
    expect(applyCatalogConstraints('get_menu', {}, 'Make it milder', user, 1).max_spice).toBe(0);
    expect(formatAuthoritativeSearch({ restaurants: [] }, false, 'Swap this for something less spicy', user))
      .toContain('No less-spicy alternative is available');
    expect(formatAuthoritativeMenu({ restaurant: { name: 'Test' }, dishes: [] }, false, 'Make it milder'))
      .toContain('No less-spicy alternative is available');
  });

  it('clarifies vague search before invoking the provider or MCP', async () => {
    const provider: LlmProvider = {
      configured: true,
      complete: async () => { throw new Error('provider should not be called'); },
    };
    const service = new AgentService(provider);
    const reply = await service.chat({
      id: 'vague-agent-user', email: 'vague-agent@example.com', city: '', diet: 'jain', allergens: ['gluten'], defaultBudget: 500,
    }, 'http://127.0.0.1:1/mcp', 'not-used', 'Find me something good');
    expect(reply.provider).toBe('deterministic');
    expect(reply.activities).toEqual([]);
    expect(reply.reply).toContain('What should I optimize for first');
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

  it('preserves per-item and combined budgets for multi-dish requests', () => {
    expect(multiDishConstraintsFromMessage('Find two dishes, each under ₹300, combined budget ₹500')).toEqual({
      quantity: 2, perItemBudget: 300, perItemStrict: true, combinedBudget: 500,
    });
    const output = formatAuthoritativeSearch({
      restaurants: [{
        restaurant: { id: 'R001', name: 'Verified', city: 'Mumbai', cuisine: 'South Indian', rating: 4.5, is_open: true, price_band: 2 },
        dishes: [
          { id: 'D1', name: 'One', price: 299, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 1, prep_minutes: 10, rating: 4 },
          { id: 'D2', name: 'Two', price: 200, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 1, prep_minutes: 10, rating: 4 },
        ],
      }],
      combinations: [{ restaurantId: 'R001', restaurantName: 'Verified', items: [
        { dishId: 'D1', name: 'One', quantity: 1, unitPrice: 299, lineTotal: 299 },
        { dishId: 'D2', name: 'Two', quantity: 1, unitPrice: 200, lineTotal: 200 },
      ], total: 499 }],
    }, false, 'Find two dishes, each under ₹300, combined budget ₹500');
    expect(output).toContain('quantity 1');
    expect(output).toContain('One (ID: D1) — ₹299');
    expect(output).toContain('Two (ID: D2) — ₹200');
    expect(output).toContain('combined total ₹499');
  });

  it('calculates and formats combinations from verified restaurant dishes when MCP omits a precomputed list', () => {
    const output = formatAuthoritativeSearch({ restaurants: [{
      restaurant: { id: 'R001', name: 'Verified', city: 'Mumbai', cuisine: 'South Indian', rating: 4.5, is_open: true, price_band: 2 },
      dishes: [
        { id: 'D1', name: 'One', price: 299, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 1, prep_minutes: 10, rating: 4 },
        { id: 'D2', name: 'Two', price: 200, veg_type: 'veg', jain_friendly: true, allergens: [], spice_level: 1, prep_minutes: 10, rating: 4 },
      ],
    }] }, false, 'Find two dishes, each under ₹300, combined budget ₹500');
    expect(output).toContain('One (ID: D1) — ₹299');
    expect(output).toContain('Two (ID: D2) — ₹200');
    expect(output).toContain('combined total ₹499');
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

  it('routes exact IDs and factual price/allergen questions without recommendation filters', () => {
    const user = { id: 'facts-user', email: 'facts@example.com', city: 'Mumbai', diet: 'jain' as const, allergens: ['peanut'], defaultBudget: 100 };
    expect(explicitDishIdFromMessage('What is the price and allergen list for D0001?')).toBe('D0001');
    expect(classifyAgentIntent('What is the price and allergen list for D0001?')).toBe('exact_dish_lookup');
    expect(applyCatalogConstraints('search_restaurants', {}, 'What is the price and allergen list for D0001?', user)).toEqual({
      factual: true, exact_dish_id: 'D0001', query: 'D0001',
    });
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

  it('keeps egg dish names separate from explicit eggetarian diet requests', () => {
    const user = {
      id: 'egg-allergy-user', email: 'egg@example.com', city: 'Chennai', diet: 'nonveg' as const,
      allergens: ['egg'], defaultBudget: 500,
    };
    expect(applyCatalogConstraints('search_restaurants', { query: 'egg fried rice' }, 'egg fried rice please', user))
      .toMatchObject({ diet: 'nonveg', exclude_allergens: ['egg'], query: 'egg fried rice' });
    expect(applyCatalogConstraints('search_restaurants', {}, 'I follow an eggetarian diet and want fried rice', user))
      .toMatchObject({ diet: 'eggetarian' });
  });

  it('extracts bare under-budget values without mistaking ETA minutes for budget', () => {
    expect(explicitBudgetFromMessage('a vegetarian dinner under 350')).toBe(350);
    expect(explicitBudgetFromMessage('arrive within 30 minutes')).toBeUndefined();
  });

  it('carries constraint-only follow-ups while allowing the latest city and budget to win', () => {
    expect(isContextualCatalogFollowUp('under ₹300')).toBe(true);
    expect(isContextualCatalogFollowUp('in Bengaluru')).toBe(true);
    const merged = mergeCatalogRequest('Find Jain food in Mumbai', 'in Bengaluru under ₹300');
    expect(applyCatalogConstraints('search_restaurants', {}, merged, {
      id: 'context-user', email: 'context@example.com', city: 'Mumbai', diet: 'veg', allergens: [], defaultBudget: 500,
    })).toMatchObject({ city: 'Bengaluru', diet: 'jain', max_price: 300 });
  });

  it('treats an unconstrained meal request as clarification-worthy while preserving specific meal searches', () => {
    expect(isVagueSearchIntent('I want lunch')).toBe(true);
    expect(isVagueSearchIntent('Find a Jain lunch')).toBe(false);
  });

  it('does not use cuisine or soft preference words as dish-name queries', () => {
    const user = {
      id: 'cuisine-user', email: 'cuisine@example.com', city: 'Pune', diet: 'veg' as const,
      allergens: ['soy'], defaultBudget: 500,
    };
    expect(applyCatalogConstraints('search_restaurants', { query: 'Chinese' }, 'Chinese food, I am allergic to soy', user))
      .not.toHaveProperty('query');
    expect(applyCatalogConstraints('search_restaurants', { query: 'light lunch' }, 'get me a light Jain lunch', {
      ...user, city: 'Mumbai', diet: 'jain', allergens: [],
    })).not.toHaveProperty('query');
  });

  it('keeps named dish searches separate from cuisine searches and treats delivery as a search constraint', () => {
    const user = {
      id: 'entity-user', email: 'entity@example.com', city: 'Mumbai', diet: 'veg' as const,
      allergens: [], defaultBudget: 500,
    };
    expect(searchEntityForMessage('Find Dabeli in Mumbai')).toBe('dish');
    expect(classifyAgentIntent('Find Dabeli in Mumbai')).toBe('dish_search');
    expect(explicitDishQueryFromMessage('Dosa')).toBe('Dosa');
    expect(isCatalogDiscoveryRequest('Dosa')).toBe(true);
    expect(applyCatalogConstraints('search_restaurants', { cuisine: 'Dosa' }, 'Dosa', user))
      .toMatchObject({ query: 'Dosa', diet: 'veg', max_price: 500, city: 'Mumbai' });
    expect(applyCatalogConstraints('search_restaurants', { cuisine: 'Dosa' }, 'Dosa', user)).not.toHaveProperty('cuisine');
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find dishes such as Dosa under ₹300', user))
      .toMatchObject({ query: 'Dosa', max_price: 300 });
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find Dabeli in Mumbai', user)).toMatchObject({ query: 'Dabeli', city: 'Mumbai' });
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find Dosa under ₹300', user)).toMatchObject({ query: 'Dosa', max_price: 300 });
    expect(applyCatalogConstraints('search_restaurants', { query: 'Chinese' }, 'Find Chinese restaurants within 30 minutes', user)).toMatchObject({ cuisine: 'Chinese', max_eta_minutes: 30 });
    expect(hasMutationIntent('Find restaurants with delivery within 30 minutes')).toBe(false);
    expect(hasMutationIntent('place my order')).toBe(true);
    expect(restaurantNameMatches('Dosa Express 2', 'Dosa')).toBe(false);
    expect(restaurantNameMatches('Dosa Express 2', 'Dosa Express')).toBe(true);
  });

  it('treats Jain as a compatible narrowing of a saved vegetarian preference', () => {
    expect(dietPreferenceConflicts('veg', 'jain')).toBe(false);
    expect(dietPreferenceConflicts('veg', 'nonveg')).toBe(true);
    expect(applyCatalogConstraints('search_restaurants', {}, 'Find Jain food under ₹300', {
      id: 'diet-user', email: 'diet@example.com', city: 'Mumbai', diet: 'veg', allergens: ['peanut'], defaultBudget: 500,
    })).toMatchObject({ diet: 'jain', max_price: 300, exclude_allergens: ['peanut'] });
  });

  it('lets later explicit budget and ETA constraints override earlier temporary values', () => {
    const merged = mergeCatalogRequest('Find vegetarian food under ₹300 within 30 minutes', 'under ₹800 within 45 minutes');
    expect(explicitBudgetFromMessage(merged)).toBe(800);
    expect(explicitEtaLimitFromMessage(merged)).toBe(45);
    expect(isContextualCatalogFollowUp('under ₹800 within 45 minutes')).toBe(true);
  });

  it('recognizes natural restaurant references and leaves ambiguous references unresolved', () => {
    expect(isRestaurantScopedFollowUp('show its menu')).toBe(true);
    expect(isRestaurantScopedFollowUp("show that restaurant's menu again")).toBe(true);
    expect(isRestaurantScopedFollowUp('what are its cheapest vegetarian dishes')).toBe(true);
    expect(isRestaurantScopedFollowUp('show it again')).toBe(true);
    expect(isRestaurantScopedFollowUp('their cheapest dishes')).toBe(true);
    expect(referencedRestaurantIndex('the first restaurant', 3)).toBe(0);
    expect(referencedRestaurantIndex('the third restaurant', 3)).toBe(2);
    expect(referencedRestaurantIndex('the previous restaurant', 1)).toBe(0);
    expect(referencedRestaurantIndex('that one', 3)).toBeUndefined();
    expect(referencedRestaurantIndex('that restaurant', 1)).toBe(0);
    expect(referencedRestaurantIndex('that restaurant', 3)).toBeUndefined();
    expect(isQuantityUpdateRequest('double it')).toBe(true);
    expect(isQuantityUpdateRequest('make it two')).toBe(true);
    expect(quantityUpdateFromMessage('increase the quantity to two')).toEqual({ operation: 'set', quantity: 2 });
    expect(quantityUpdateFromMessage('add one more')).toEqual({ operation: 'add', quantity: 1 });
    expect(isExplicitConfirmation('yes, place the order')).toBe(true);
    expect(isExplicitConfirmation('go ahead and place it')).toBe(true);
    expect(isExplicitConfirmation('yes')).toBe(true);
    expect(isExplicitConfirmation('yes, search restaurants')).toBe(false);
  });

  it('shows comparison criteria from structured restaurant results', () => {
    const output = formatAuthoritativeSearch({ restaurants: [{
      restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Mumbai', cuisine: 'South Indian', rating: 4.7, is_open: true, price_band: 2 },
      eta: { etaMinutes: 24 },
      dishes: [{ id: 'D0009', name: 'Rava Upma', price: 228, veg_type: 'veg', allergens: [], spice_level: 2, prep_minutes: 10, rating: 4.2 }],
    }] }, false, 'Compare restaurants in Mumbai');
    expect(output).toContain('## Restaurant comparison');
    expect(output).toContain('Price band 2 · Rating 4.7/5 · ETA 24 min · 1 compatible dish');
  });

  it('explains an allergen conflict when cuisine matches but every dish is incompatible', () => {
    const output = formatAuthoritativeSearch({
      restaurants: [],
      diagnostics: [{ code: 'DietOrAllergenConflict', message: 'Dish contains an excluded allergen: soy' }],
    }, false, 'Chinese food, I am allergic to soy', {
      id: 'soy-user', email: 'soy@example.com', city: 'Pune', diet: 'veg', allergens: ['soy'], defaultBudget: 500,
    });
    expect(output).toContain('soy');
    expect(output).toContain('Update the diet/allergen profile or ask for compatible alternatives');
  });

  it('keeps blocked-search explanations constraint-focused instead of listing unrelated candidates', () => {
    const output = formatAuthoritativeSearch({
      restaurants: [],
      diagnostics: [
        { code: 'SpiceRestriction', message: 'Lemon Rice (Regular) has spice level 2, below the requested minimum of 4' },
        { code: 'ClosedRestaurant', message: 'Spice Junction 13 is closed' },
        { code: 'BudgetRestriction', message: 'Lemon Rice (Special) costs ₹343, above the ₹300 budget' },
      ],
    }, false, 'Find spicy food under ₹300');
    expect(output).toContain('₹300 budget');
    expect(output).toContain('requested spice range');
    expect(output).not.toContain('Lemon Rice');
    expect(output).not.toContain('Spice Junction 13');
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

  it('clears server-side conversation context without affecting a fresh conversation', async () => {
    const messageCounts: number[] = [];
    const provider: LlmProvider = {
      configured: true,
      complete: async (messages) => {
        messageCounts.push(messages.length);
        return { provider: 'test', message: { role: 'assistant', content: 'Okay.' } };
      },
    };
    const service = new AgentService(provider);
    const user = { id: 'conversation-reset-user', email: 'reset@example.com', city: 'Mumbai', diet: 'veg' as const, allergens: [], defaultBudget: 500 };
    const first = await service.chat(user, 'http://127.0.0.1:1/mcp', 'not-used', 'Find something spicy');
    await service.chat(user, 'http://127.0.0.1:1/mcp', 'not-used', 'Show its menu', first.conversationId);
    expect(() => service.resetConversation('different-user', first.conversationId)).toThrow('Conversation not found');
    const conversations = (service as unknown as { conversations: Map<string, unknown> }).conversations;
    expect(conversations.has(first.conversationId)).toBe(true);
    service.resetConversation(user.id, first.conversationId);
    expect(conversations.has(first.conversationId)).toBe(false);
    await service.chat(user, 'http://127.0.0.1:1/mcp', 'not-used', 'Start fresh', first.conversationId);

    expect(messageCounts[0]).toBe(2);
    expect(messageCounts[1]).toBe(2);
    expect(messageCounts[2]).toBe(2);
  });

  it('answers profile questions from the current authenticated profile, including missing fields', () => {
    const user = {
      id: 'profile-facts-user', email: 'facts@example.com', name: 'Yash', city: 'Mumbai', diet: 'jain' as const,
      allergens: ['peanut'], foodPreferences: ['South Indian' as const], defaultBudget: 500,
      address: { label: 'Home', line1: 'Ghatkopar East', city: 'Mumbai', lat: 19.08, lng: 72.91 },
    };
    expect(profileFactFieldsFromMessage('What is my saved address and budget?')).toEqual(['address', 'budget']);
    expect(profileFactFieldsFromMessage('my budget?')).toEqual(['budget']);
    expect(formatProfileFacts(user, ['name', 'address', 'city', 'diet', 'allergens', 'budget', 'foodPreferences']))
      .toContain('Your saved delivery address is Ghatkopar East, Mumbai.');
    expect(formatProfileFacts(user, ['diet', 'budget'])).toContain('Diet: jain.');
    expect(formatProfileFacts({ ...user, name: undefined, address: undefined, foodPreferences: [] }, ['name', 'address', 'foodPreferences']))
      .toContain('Name: not saved.');
    expect(formatProfileFacts({ ...user, name: undefined, address: undefined, foodPreferences: [] }, ['name', 'address', 'foodPreferences']))
      .toContain('Your delivery address is not saved.');
  });

  it('answers profile questions without an LLM provider and uses the latest request user', async () => {
    const service = new AgentService({ configured: true, complete: async () => ({ message: { role: 'assistant', content: 'unreachable' } }) });
    const reply = await service.chat({
      id: 'profile-live-user', email: 'live@example.com', city: 'Bengaluru', diet: 'veg', allergens: [], defaultBudget: 300,
    }, 'http://127.0.0.1:1/mcp', 'not-used', 'What is my city and budget?');
    expect(reply.provider).toBe('deterministic');
    expect(reply.reply).toContain('City: Bengaluru.');
    expect(reply.reply).toContain('Default budget: ₹300.');
  });

  it('recognizes supported profile updates without letting the model claim persistence', () => {
    expect(classifyAgentIntent('Change my budget to ₹300')).toBe('profile_update');
    expect(classifyAgentIntent('What is my saved diet?')).toBe('profile_retrieval');
    expect(classifyAgentIntent('Show me the menu for Chaat Hub 1')).toBe('menu_lookup');
    expect(classifyAgentIntent('Change my cart quantity')).toBe('ordering');
    expect(profileUpdateFromMessage('Change my diet to Jain')?.payload).toEqual({ diet: 'jain' });
    expect(profileUpdateFromMessage('update my diet from Jain to veg')?.payload).toEqual({ diet: 'veg' });
    expect(profileUpdateFromMessage('update diet in my profile to Jain')?.payload).toEqual({ diet: 'jain' });
    expect(profileUpdateFromMessage('set my city to Mumbai')?.payload).toEqual({ city: 'Mumbai' });
    expect(profileUpdateFromMessage('set city in my profile to Mumbai')?.payload).toEqual({ city: 'Mumbai' });
    expect(profileUpdateFromMessage('update my budget to ₹750')?.payload).toEqual({ budget: 750 });
    expect(profileUpdateFromMessage('update my budget in profile from 500 to 800')?.payload).toEqual({ budget: 800 });
    expect(profileUpdateFromMessage('set my default budget from ₹500 to ₹800')?.payload).toEqual({ budget: 800 });
    expect(profileUpdateFromMessage('save my allergies to peanuts and dairy')?.payload).toEqual({ allergens: ['peanut', 'dairy'] });
    expect(profileUpdateFromMessage('save allergies in my profile to peanuts and tree nut')?.payload).toEqual({ allergens: ['peanut', 'tree_nut'] });
    expect(profileUpdateFromMessage('Remove gluten from my allergies.')).toMatchObject({
      allergenChange: { mode: 'remove', allergens: ['gluten'] },
    });
    expect(profileUpdateFromMessage("I don't want gluten considered anymore.")).toMatchObject({
      allergenChange: { mode: 'remove', allergens: ['gluten'] },
    });
    expect(profileUpdateFromMessage('Stop excluding gluten from my food options.')).toMatchObject({
      allergenChange: { mode: 'remove', allergens: ['gluten'] },
    });
    expect(profileUpdateFromMessage('Chinese food, I am allergic to soy')).toBeUndefined();
    expect(profileUpdateFromMessage('update my food preferences to South Indian and Desserts')?.payload).toEqual({ foodPreferences: ['Desserts', 'South Indian'] });
    expect(profileUpdateFromMessage('update food preferences in my profile to South Indian and Desserts')?.payload).toEqual({ foodPreferences: ['Desserts', 'South Indian'] });
    expect(profileUpdateFromMessage('change my name in profile to Twiggy User')?.payload).toEqual({ name: 'Twiggy User' });
    expect(profileUpdateFromMessage('change my name from Rajesh to Yashvi')?.payload).toEqual({ name: 'Yashvi' });
    expect(profileUpdateFromMessage('change my address to Ghatkopar East, Mumbai lat 19.08 lng 72.91')?.payload).toEqual({
      address: { label: 'Home', line1: 'Ghatkopar East', city: 'Mumbai', lat: 19.08, lng: 72.91 },
    });
    expect(profileUpdateFromMessage('Find food within my budget')).toBeUndefined();
  });

  it('keeps exact dish searches at dish level and detects natural order confirmation', () => {
    expect(dishNameMatches('Chicken Biryani', 'Chicken biryani')).toBe(true);
    expect(explicitDishQueryFromMessage('Give me options for egg fried rice')).toBe('egg fried rice');
    expect(explicitDishQueryFromMessage('Find chicken biryani for two')).toBe('chicken biryani');
    expect(explicitDishQueryFromMessage('chicken biryani for two')).toBe('chicken biryani');
    expect(explicitDishQueryFromMessage('Show dishes called paneer tikka for 3')).toBe('paneer tikka');
    expect(isExplicitConfirmation('Yes, place this order')).toBe(true);
    expect(isExplicitConfirmation('yes, search restaurants')).toBe(false);
  });

  it('asks for a numeric budget after a dish-intent follow-up instead of searching empty budget', async () => {
    const service = new AgentService({ configured: true, complete: async () => ({ message: { role: 'assistant', content: 'unreachable' } }) });
    const user = {
      id: 'budget-clarification-user', email: 'budget-clarification@example.com', city: 'Mumbai' as const,
      diet: 'eggetarian' as const, allergens: [], defaultBudget: 500,
    };
    const first = await service.chat(user, 'http://127.0.0.1:1/mcp', 'not-used', 'Give me options for egg fried rice');
    expect(first.reply).toBe('unreachable');
    const second = await service.chat(user, 'http://127.0.0.1:1/mcp', 'not-used', 'budget', first.conversationId);
    expect(second.provider).toBe('deterministic');
    expect(second.reply).toBe('What maximum budget should I use, in rupees?');
  });

  it('asks before replacing a saved vegetarian policy for an explicit chicken dish', async () => {
    const service = new AgentService({ configured: false, complete: async () => ({ message: { role: 'assistant', content: 'unreachable' } }) });
    const reply = await service.chat({
      id: 'chicken-conflict-user', email: 'chicken-conflict@example.com', city: 'Mumbai', diet: 'veg', allergens: [], defaultBudget: 500,
    }, 'http://127.0.0.1:1/mcp', 'not-used', 'Find chicken biryani');
    expect(reply.reply).toContain('saved diet is veg');
    expect(reply.reply).toContain('Reply yes to override');
    expect(reply.activities).toHaveLength(0);
  });

  it('persists a chat budget update through the authenticated profile API and returns its saved value', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe('PATCH');
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer session-token' });
      expect(JSON.parse(String(init?.body))).toEqual({ budget: 300 });
      return new Response(JSON.stringify({ user: {
        id: 'profile-update-user', email: 'profile-update@example.com', city: 'Mumbai', diet: 'veg', allergens: [],
        foodPreferences: [], defaultBudget: 300,
      } }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new AgentService({ configured: false, complete: async () => ({ message: { role: 'assistant', content: 'unreachable' } }) });
    const reply = await service.chat({
      id: 'profile-update-user', email: 'profile-update@example.com', city: 'Mumbai', diet: 'veg', allergens: [], defaultBudget: 500,
    }, 'http://twiggy.test/mcp', 'session-token', 'Change my budget to ₹300');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reply.user?.defaultBudget).toBe(300);
    expect(reply.reply).toContain('₹300');
  });

  it('applies semantic allergy removals through PATCH without dropping other saved allergies', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toEqual({ allergens: ['peanut'] });
      return new Response(JSON.stringify({ user: {
        id: 'allergy-update-user', email: 'allergy-update@example.com', city: 'Mumbai', diet: 'veg',
        allergens: ['peanut'], defaultBudget: 500,
      } }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const service = new AgentService({ configured: false, complete: async () => ({ message: { role: 'assistant', content: 'unreachable' } }) });
    const reply = await service.chat({
      id: 'allergy-update-user', email: 'allergy-update@example.com', city: 'Mumbai', diet: 'veg',
      allergens: ['peanut', 'gluten'], defaultBudget: 500,
    }, 'http://twiggy.test/mcp', 'session-token', "I don't want gluten considered anymore.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reply.user?.allergens).toEqual(['peanut']);
    expect(reply.reply).toContain('gluten');
  });

  it('sends every supported chat profile update to the authenticated PATCH endpoint', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({ user: {
      id: 'profile-all-user', email: 'profile-all@example.com', name: 'Twiggy User', city: 'Mumbai', diet: 'jain',
      allergens: ['peanut', 'dairy'], foodPreferences: ['Desserts'], defaultBudget: 800,
      address: { label: 'Home', line1: 'Ghatkopar East', city: 'Mumbai', lat: 19.086, lng: 72.908 },
    } }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new AgentService({ configured: false, complete: async () => ({ message: { role: 'assistant', content: 'unreachable' } }) });
    const user = {
      id: 'profile-all-user', email: 'profile-all@example.com', city: 'Mumbai' as const, diet: 'veg' as const,
      allergens: [], foodPreferences: [], defaultBudget: 500,
    };
    const cases: Array<[string, Record<string, unknown>]> = [
      ['change my name to Twiggy User', { name: 'Twiggy User' }],
      ['change my city to Mumbai', { city: 'Mumbai' }],
      ['change my diet to Jain', { diet: 'jain' }],
      ['change my allergies to peanut and dairy', { allergens: ['peanut', 'dairy'] }],
      ['change my food preferences to Desserts', { foodPreferences: ['Desserts'] }],
      ['change my budget to ₹800', { budget: 800 }],
      ['change my address to Ghatkopar East, Mumbai lat 19.086 lng 72.908', { address: { label: 'Home', line1: 'Ghatkopar East', city: 'Mumbai', lat: 19.086, lng: 72.908 } }],
    ];
    for (const [message, payload] of cases) {
      expect(profileUpdateFromMessage(message)?.payload, message).toEqual(payload);
      await service.chat(user, 'http://twiggy.test/mcp', 'session-token', message);
    }
    expect(fetchMock).toHaveBeenCalledTimes(cases.length);
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual(cases.map(([, payload]) => payload));
  });
});
