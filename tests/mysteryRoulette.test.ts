import { describe, expect, it, vi } from 'vitest';
import { AgentService } from '../src/agent/agentService';
import { selectMysteryRestaurant } from '../src/services/rouletteService';
import * as rouletteService from '../src/services/rouletteService';
import type { AuthenticatedUser } from '../src/types/domain';

const user: AuthenticatedUser = {
  id: 'roulette-user',
  email: 'roulette@example.com',
  city: 'Mumbai',
  diet: 'jain',
  allergens: ['peanut'],
  foodPreferences: ['South Indian'],
  defaultBudget: 500,
};

const candidates = [
  {
    restaurant: { id: 'R001', name: 'South Pick', city: 'Mumbai', cuisine: 'South Indian', rating: 4.4, is_open: true, price_band: 2 },
    eta: { etaMinutes: 25 },
    dishes: [{ id: 'D001', name: 'Jain Dosa', price: 480 }],
  },
  {
    restaurant: { id: 'R002', name: 'North Pick', city: 'Mumbai', cuisine: 'North Indian', rating: 4.9, is_open: true, price_band: 3 },
    eta: { etaMinutes: 20 },
    dishes: [{ id: 'D002', name: 'Jain Thali', price: 300 }],
  },
] as any;

describe('Mystery Restaurant Roulette', () => {
  it('selects only supplied eligible restaurants for completely random mode', () => {
    expect(selectMysteryRestaurant(candidates, 'random', user, () => 0).restaurant.id).toBe('R001');
    expect(selectMysteryRestaurant(candidates, 'random', user, () => 0.99).restaurant.id).toBe('R002');
  });

  it('prioritizes saved cuisine preferences in My Taste mode', () => {
    expect(selectMysteryRestaurant(candidates, 'taste', user, () => 0).restaurant.id).toBe('R001');
  });

  it('chooses the eligible restaurant that makes the most of the saved budget', () => {
    expect(selectMysteryRestaurant(candidates, 'budget', user, () => 0).restaurant.id).toBe('R001');
  });

  it('fails safely instead of inventing a restaurant when no candidates are eligible', () => {
    expect(() => selectMysteryRestaurant([], 'random', user, () => 0)).toThrow('No open restaurant matches');
  });

  it('updates the active conversation on Spin Again and clears it on New Conversation reset', async () => {
    const firstRestaurant = { id: 'R001', name: 'First', city: 'Mumbai', cuisine: 'South Indian', rating: 4.5, is_open: true, price_band: 2 };
    const secondRestaurant = { id: 'R002', name: 'Second', city: 'Mumbai', cuisine: 'North Indian', rating: 4.6, is_open: true, price_band: 2 };
    const mystery = vi.spyOn(rouletteService, 'mysteryRestaurant')
      .mockResolvedValueOnce({ mode: 'random', restaurant: firstRestaurant, eta: { etaMinutes: 20 }, dishes: [{ id: 'D001' }] } as any)
      .mockResolvedValueOnce({ mode: 'random', restaurant: secondRestaurant, eta: { etaMinutes: 22 }, dishes: [{ id: 'D002' }] } as any);
    const agent = new AgentService({ configured: false, complete: async () => ({ message: { role: 'assistant', content: '' } }) });
    const first = await agent.mysteryRestaurant(user, 'random');
    const second = await agent.mysteryRestaurant(user, 'random', first.conversationId);
    const conversations = (agent as unknown as { conversations: Map<string, any> }).conversations;
    expect(first.reply).toBe("I've picked First for you!");
    expect(first.mystery).toMatchObject({ restaurant: firstRestaurant, dishes: [{ id: 'D001' }] });
    expect(second.mystery).toMatchObject({ restaurant: secondRestaurant });
    expect(conversations.get(first.conversationId).catalogContext).toMatchObject({ restaurantId: 'R002', restaurantIds: ['R002'] });
    agent.resetConversation(user.id, first.conversationId);
    expect(conversations.has(first.conversationId)).toBe(false);
    expect(mystery).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
  });
});
