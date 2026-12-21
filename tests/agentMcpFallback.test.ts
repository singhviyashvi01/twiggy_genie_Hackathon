import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AgentService, explicitBudgetFromMessage, filterMenuForPresentation, formatAuthoritativeMenu } from '../src/agent/agentService';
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
