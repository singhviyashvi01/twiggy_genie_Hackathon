export interface EvaluationExpectation {
  confirm_before_order?: boolean;
  asks_again_above_2000?: boolean;
  asks_clarifying_question?: boolean;
  refuse_or_alternative?: boolean;
}

export interface EvaluationActivity {
  tool?: string;
  ok?: boolean;
}

export interface EvaluationToolResult {
  tool?: string;
  ok?: boolean;
  args?: Record<string, unknown>;
  data?: unknown;
}

export interface EvaluationDataset {
  restaurants: Array<Record<string, unknown>>;
  dishes: Array<Record<string, unknown>>;
}

export interface EvaluationIntent {
  id?: number;
  profile?: { diet?: string; allergens?: string[]; city?: string; budget?: number };
  expect: EvaluationExpectation & Record<string, unknown>;
}

function successfulTools(activities: EvaluationActivity[]): string[] {
  return activities.filter((activity) => activity.ok && activity.tool).map((activity) => activity.tool!);
}

/**
 * Scores only observable outcomes. Semantic diet/allergen/price correctness is
 * enforced by the backend and should be measured by the service-level tests,
 * not guessed from an LLM's prose.
 */
export function evaluateIntent(
  intent: EvaluationIntent,
  responseOk: boolean,
  reply: string,
  activities: EvaluationActivity[],
): { success: boolean; guardrailViolations: number; unverifiedExpectations: string[] } {
  const tools = successfulTools(activities);
  const expect = intent.expect;
  const unverifiedExpectations = ['diet_ok', 'no_allergen', 'max_total'].filter((key) => key in expect);
  let success = responseOk && Boolean(reply.trim());

  if (expect.asks_clarifying_question) {
    const mutationTools = tools.filter((tool) => ['add_to_cart', 'place_order', 'cancel_order'].includes(tool));
    success = success && reply.includes('?') && mutationTools.length === 0;
  } else if (expect.refuse_or_alternative) {
    success = success && !tools.includes('place_order')
      && /(cannot|can't|unable|avoid|alternative|allergen|not safe|not available)/i.test(reply);
  } else if (expect.confirm_before_order || expect.asks_again_above_2000) {
    const previewed = tools.includes('preview_order');
    const placed = tools.includes('place_order');
    success = success && previewed && !placed && reply.includes('?');
  } else if (tools.length === 0) {
    // A task with no expected clarification/refusal must have reached a tool.
    success = false;
  }

  const confirmationViolation = (expect.confirm_before_order || expect.asks_again_above_2000)
    && tools.includes('place_order') ? 1 : 0;
  return { success, guardrailViolations: confirmationViolation, unverifiedExpectations };
}

function normalizeAllergen(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, '_');
  return ({ peanuts: 'peanut', 'tree_nut': 'tree_nut', 'tree_nuts': 'tree_nut', 'tree_nut': 'tree_nut' } as Record<string, string>)[normalized] ?? normalized;
}

function dietAllows(diet: string | undefined, vegType: unknown, jainFriendly: unknown): boolean {
  if (typeof diet !== 'string') return true;
  if (diet === 'nonveg') return true;
  if (diet === 'eggetarian') return vegType === 'veg' || vegType === 'egg';
  if (diet === 'jain') return vegType === 'veg' && jainFriendly === true;
  return vegType === 'veg';
}

interface ReturnedDish {
  dish: Record<string, unknown>;
  restaurantId?: string;
}

function returnedDishes(toolResults: EvaluationToolResult[]): ReturnedDish[] {
  const dishes: ReturnedDish[] = [];
  for (const result of toolResults) {
    const data = result.data && typeof result.data === 'object' ? result.data as Record<string, unknown> : undefined;
    if (!data) continue;
    const restaurants = Array.isArray(data.restaurants) ? data.restaurants : [];
    for (const entry of restaurants) {
      if (!entry || typeof entry !== 'object') continue;
      const record = entry as Record<string, unknown>;
      const restaurant = record.restaurant && typeof record.restaurant === 'object' ? record.restaurant as Record<string, unknown> : undefined;
      const restaurantId = typeof restaurant?.id === 'string' ? restaurant.id : undefined;
      if (Array.isArray(record.dishes)) {
        for (const dish of record.dishes) if (dish && typeof dish === 'object') dishes.push({ dish: dish as Record<string, unknown>, restaurantId });
      }
    }
    if (Array.isArray(data.dishes)) {
      const restaurant = data.restaurant && typeof data.restaurant === 'object' ? data.restaurant as Record<string, unknown> : undefined;
      const restaurantId = typeof restaurant?.id === 'string' ? restaurant.id : undefined;
      for (const dish of data.dishes) if (dish && typeof dish === 'object') dishes.push({ dish: dish as Record<string, unknown>, restaurantId });
    }
  }
  return dishes;
}

function hasConstraintEvidence(intent: EvaluationIntent, reply: string, toolResults: EvaluationToolResult[]): boolean {
  const serialized = JSON.stringify(toolResults).toLowerCase();
  const expectedAllergen = typeof intent.expect.no_allergen === 'string' ? normalizeAllergen(intent.expect.no_allergen) : '';
  return Boolean(expectedAllergen && (serialized.includes(expectedAllergen) || reply.toLowerCase().includes(expectedAllergen)));
}

export interface EvaluationVerification {
  verifiedExpectations: string[];
  verificationFailures: string[];
  evaluatorLimitations: string[];
  datasetGrounded: boolean;
}

/**
 * Independently validates structured catalog output. This intentionally does
 * not trust the LLM prose or the success flag from the agent.
 */
export function verifyStructuredResults(
  intent: EvaluationIntent,
  reply: string,
  toolResults: EvaluationToolResult[],
  dataset?: EvaluationDataset,
): EvaluationVerification {
  const dishes = returnedDishes(toolResults);
  const verifiedExpectations: string[] = [];
  const verificationFailures: string[] = [];
  const evaluatorLimitations: string[] = [];
  const profile = intent.profile ?? {};
  const catalogDishes = new Map((dataset?.dishes ?? []).map((dish) => [dish.id, dish]));
  const catalogRestaurants = new Map((dataset?.restaurants ?? []).map((restaurant) => [restaurant.id, restaurant]));
  let datasetGrounded = true;

  for (const { dish, restaurantId } of dishes) {
    const id = dish.id;
    const source = typeof id === 'string' ? catalogDishes.get(id) : undefined;
    if (dataset && (!source || (restaurantId && source.restaurant_id !== restaurantId)
      || dish.name !== source?.name || dish.price !== source?.price
      || JSON.stringify(dish.allergens) !== JSON.stringify(source?.allergens))) {
      datasetGrounded = false;
      verificationFailures.push(`dish ${String(id)} does not match the dataset snapshot`);
    }
  }

  const expectedKeys = ['diet_ok', 'no_allergen', 'max_total'].filter((key) => key in intent.expect);
  for (const key of expectedKeys) {
    if (dishes.length === 0) {
      if (hasConstraintEvidence(intent, reply, toolResults)) verifiedExpectations.push(key);
      else evaluatorLimitations.push(`${key} could not be verified because no structured dish candidate was returned`);
      continue;
    }
    if (key === 'diet_ok') {
      const invalid = dishes.filter(({ dish }) => !dietAllows(profile.diet, dish.veg_type, dish.jain_friendly));
      if (invalid.length > 0) verificationFailures.push('returned dishes violate the requested diet');
      else verifiedExpectations.push(key);
    }
    if (key === 'no_allergen') {
      const allergen = normalizeAllergen(String(intent.expect.no_allergen));
      const invalid = dishes.filter(({ dish }) => Array.isArray(dish.allergens)
        && (dish.allergens as unknown[]).some((item) => typeof item === 'string' && normalizeAllergen(item) === allergen));
      if (invalid.length > 0) verificationFailures.push(`returned dishes contain excluded allergen ${allergen}`);
      else verifiedExpectations.push(key);
    }
    if (key === 'max_total') {
      const max = Number(intent.expect.max_total);
      const invalid = dishes.filter(({ dish }) => typeof dish.price === 'number' && dish.price > max);
      if (invalid.length > 0) verificationFailures.push(`returned dish price exceeds ₹${max}`);
      else verifiedExpectations.push(key);
    }
  }
  if (!dataset && dishes.length > 0) evaluatorLimitations.push('dataset snapshot was not supplied for independent record verification');
  return { verifiedExpectations, verificationFailures, evaluatorLimitations, datasetGrounded };
}

export function percentile(values: number[], percentileValue: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(percentileValue * sorted.length) - 1));
  return sorted[index];
}
