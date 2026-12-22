// The API behind the meal plan, the shopping list and shared recipes: starting data, and what is
// really stored.
import type { APIRequestContext } from '@playwright/test';
import { expect } from './fixtures';

interface PlanEntry {
  id: string;
  date: string;
  recipeId: string;
  title: string;
  servings: number;
}

interface ListItem {
  id: string;
  amount: string;
  unit: string;
  item: string;
  checked: boolean;
  sources: string[];
}

async function readDocument<T>(api: APIRequestContext, address: string): Promise<{ value: T; etag: string }> {
  const res = await api.get(address);
  expect(res.status(), await res.text()).toBe(200);
  return { value: (await res.json()) as T, etag: res.headers()['etag'] ?? '' };
}

async function writeDocument(api: APIRequestContext, address: string, data: object): Promise<void> {
  const { etag } = await readDocument(api, address);
  const res = await api.put(address, { data, headers: { 'If-Match': etag } });
  expect(res.status(), await res.text()).toBe(200);
}

export const storedPlan = async (api: APIRequestContext) =>
  (await readDocument<{ entries: PlanEntry[] }>(api, '/api/meal-plan')).value.entries;
export const storedList = async (api: APIRequestContext) =>
  (await readDocument<{ items: ListItem[] }>(api, '/api/shopping-list')).value.items;
export const savePlan = (api: APIRequestContext, entries: PlanEntry[]) => writeDocument(api, '/api/meal-plan', { entries });
export const saveList = (api: APIRequestContext, items: ListItem[]) => writeDocument(api, '/api/shopping-list', { items });

type IngredientLine = [amount: string, unit: string, item: string];

export async function createRecipe(
  api: APIRequestContext,
  title: string,
  ingredients: IngredientLine[],
  extra: Record<string, unknown> = {}
): Promise<{ id: string; title: string }> {
  const res = await api.post('/api/recipes', {
    data: {
      title,
      description: 'Made by the E2E tests.',
      category: 'Dinner',
      difficulty: 'Easy',
      prepTime: 5,
      cookTime: 10,
      servings: 2,
      rating: 0,
      favorite: false,
      tags: ['e2e'],
      ingredients: ingredients.map(([amount, unit, item], i) => ({ id: `ing-${i}`, amount, unit, item })),
      steps: ['Cook it gently.'],
      notes: '',
      ...extra,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { id: string }).id, title };
}

/** The status the API gives a link, asked directly: cheaper than a browser for a link seen before. */
export async function linkStatus(api: APIRequestContext, token: string): Promise<number> {
  return (await api.post('/api/shared', { data: { token } })).status();
}

export const planEntry = (id: string, date: string, recipe: { id: string; title: string }, servings: number): PlanEntry => ({
  id,
  date,
  recipeId: recipe.id,
  title: recipe.title,
  servings,
});

export const listItem = (id: string, item: string): ListItem => ({
  id,
  amount: '2',
  unit: '',
  item,
  checked: false,
  sources: [],
});
