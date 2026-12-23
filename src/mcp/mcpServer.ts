import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { AppError } from '../errors/AppError';
import { addCartItem, getCart, removeCartItem, updateCartItem } from '../services/cartService';
import { diagnoseSearch, findIncompatibleDishMatches, getRestaurantMenu, searchRestaurants } from '../services/catalogService';
import { cancelOrder, getOrder, placeOrder, previewOrder } from '../services/orderService';
import type { AuthenticatedUser } from '../types/domain';
import { DIETS } from '../types/domain';
import type { PreferenceOverride } from './preferenceOverride';
import { normalizeAllergens } from '../services/policyService';

type ToolResult = {
  content: [{ type: 'text'; text: string }];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function result(data: Record<string, unknown>): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data };
}

function errorResult(error: unknown): ToolResult {
  const safe = error instanceof AppError
    ? { error: error.code, message: error.message }
    : error instanceof z.ZodError
      ? { error: 'InvalidInput', message: 'Tool input is invalid' }
      : { error: 'InternalError', message: 'The request could not be completed' };
  return { content: [{ type: 'text', text: JSON.stringify(safe) }], structuredContent: safe, isError: true };
}

function safely<T>(operation: (input: any) => Promise<T>): (input: any) => Promise<ToolResult> {
  return async (input: any) => {
    try {
      return result(await operation(input) as Record<string, unknown>);
    } catch (error) {
      return errorResult(error);
    }
  };
}

export function createMcpServer(user: AuthenticatedUser, preferenceOverride?: PreferenceOverride): McpServer {
  // Overrides are only accepted from the signed, short-lived agent header.
  // Backend policy checks still run against this effective profile for every
  // catalog and cart mutation; no tool can bypass policy validation.
  const effectiveUser: AuthenticatedUser = preferenceOverride
    ? {
      ...user,
      ...(preferenceOverride.diet ? { diet: preferenceOverride.diet } : {}),
      ...(preferenceOverride.removeAllergens
        ? { allergens: user.allergens.filter((allergen) => !preferenceOverride.removeAllergens!.includes(normalizeAllergens([allergen])[0])) }
        : {}),
      ...(preferenceOverride.budget !== undefined ? { defaultBudget: preferenceOverride.budget } : {}),
    }
    : user;
  user = effectiveUser;
  const server = new McpServer({ name: 'twiggy-genie', version: '5.0.0' });
  const diet = z.enum(DIETS);

  server.registerTool('search_restaurants', {
    title: 'Search restaurants',
    description: 'Find open restaurants using catalog, diet, budget, rating and ETA filters.',
    inputSchema: z.object({
      city: z.string().trim().min(1).max(80).optional(), cuisine: z.string().trim().min(1).max(80).optional(),
      query: z.string().trim().min(1).max(100).optional(),
      factual: z.boolean().optional(), exact_dish_id: z.string().regex(/^D\d{4}$/i).optional(),
      min_rating: z.number().finite().min(0).max(5).optional(), max_eta_minutes: z.number().int().min(1).max(1440).optional(),
      max_price: z.number().finite().min(0).max(1_000_000).optional(), min_spice: z.number().int().min(0).max(5).optional(), max_spice: z.number().int().min(0).max(5).optional(),
      diet: diet.optional(), exclude_allergens: z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).max(20)]).optional(),
      open_only: z.boolean().optional(),
    }).strict(),
  }, safely(async ({ max_eta_minutes, max_price, query, factual, exact_dish_id, ...filters }) => {
    const searchFilters = { ...filters, query, factual, exact_dish_id, max_eta: max_eta_minutes, budget: max_price };
    const restaurants = await searchRestaurants(user, searchFilters);
    return {
      restaurants,
      ...(restaurants.length === 0 ? { diagnostics: await diagnoseSearch(user, searchFilters) } : {}),
      ...(query ? { incompatible_dishes: await findIncompatibleDishMatches(user, query, filters) } : {}),
    };
  }));

  server.registerTool('get_menu', {
    title: 'Get restaurant menu',
    description: 'Get structured dishes from one restaurant with diet, allergen, spice, price and text filters.',
    inputSchema: z.object({
      restaurant_id: z.string().trim().min(1).max(30), query: z.string().trim().max(100).optional(), diet: diet.optional(),
      jain_only: z.boolean().optional(),
      exclude_allergens: z.union([z.string().trim().min(1), z.array(z.string().trim().min(1)).max(20)]).optional(),
      max_spice: z.number().int().min(0).max(5).optional(), min_spice: z.number().int().min(0).max(5).optional(), max_price: z.number().finite().min(0).max(1_000_000).optional(),
    }).strict(),
  }, safely(async ({ restaurant_id, jain_only, exclude_allergens, ...filters }) => getRestaurantMenu(user, restaurant_id, {
    ...filters, diet: jain_only ? 'jain' : filters.diet, exclude_allergen: exclude_allergens,
  })));

  server.registerTool('add_to_cart', {
    title: 'Change cart item',
    description: 'Add, set the quantity of, or remove a dish in the authenticated user cart. Every operation rechecks ownership, availability, diet, allergens and server-side prices.',
    inputSchema: z.object({
      dish_id: z.string().trim().min(1).max(30),
      quantity: z.number().int().min(1).max(99).optional(),
      operation: z.enum(['add', 'set', 'remove']).optional(),
    }).strict(),
  }, safely(async ({ dish_id, quantity, operation = 'add' }) => {
    if (operation === 'remove') return { cart: await removeCartItem(user, dish_id) };
    if (quantity === undefined) throw new AppError(400, 'InvalidInput', 'Quantity is required for add and set cart operations');
    return { cart: operation === 'set'
      ? await updateCartItem(user, dish_id, quantity)
      : await addCartItem(user, dish_id, quantity) };
  }));

  server.registerTool('view_cart', {
    title: 'View cart', description: 'View the authenticated user cart with prices recalculated by the backend.',
    inputSchema: z.object({}).strict(),
  }, safely(async () => ({ cart: await getCart(user) })));

  server.registerTool('preview_order', {
    title: 'Preview order', description: 'Validate the complete authenticated cart and create a short-lived confirmation ID.',
    inputSchema: z.object({}).strict(),
  }, safely(async () => previewOrder(user)));

  server.registerTool('place_order', {
    title: 'Place order', description: 'Place an order using the single-use confirmation ID returned by preview_order.',
    inputSchema: z.object({ confirmation_id: z.string().regex(/^cnf_[A-Za-z0-9_-]{43}$/) }).strict(),
  }, safely(async ({ confirmation_id }) => ({ order: await placeOrder(user, confirmation_id) })));

  server.registerTool('track_order', {
    title: 'Track order', description: 'Retrieve an order owned by the authenticated user.',
    inputSchema: z.object({ order_id: z.string().regex(/^ord_[a-f0-9]{32}$/) }).strict(),
  }, safely(async ({ order_id }) => ({ order: await getOrder(user, order_id) })));

  server.registerTool('cancel_order', {
    title: 'Cancel order', description: 'Cancel an owned order only while it is in a cancellable lifecycle state.',
    inputSchema: z.object({ order_id: z.string().regex(/^ord_[a-f0-9]{32}$/) }).strict(),
  }, safely(async ({ order_id }) => ({ order: await cancelOrder(user, order_id) })));

  return server;
}
