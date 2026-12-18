import { app, type HttpRequest, type HttpResponseInit } from '@azure/functions';
import { randomUUID } from 'crypto';
import { resolveAuthenticatedUser } from '../auth';
import { withErrorHandling } from '../http';
import { getRecipeStore } from '../store';
import type { Ingredient, Recipe, RecipeCategory, RecipeDifficulty, RecipeInput } from '../types';

const VALID_CATEGORIES = new Set<RecipeCategory>([
  'Breakfast',
  'Lunch',
  'Dinner',
  'Dessert',
  'Snack',
  'Drink',
  'Baking',
  'Side',
]);

const VALID_DIFFICULTIES = new Set<RecipeDifficulty>(['Easy', 'Medium', 'Hard']);

function jsonResponse(body: unknown, status = 200): HttpResponseInit {
  return {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    body: JSON.stringify(body),
  };
}

function sanitizeNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function normalizeIngredients(raw: unknown): Ingredient[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((entry) => {
      const ing = entry as Partial<Ingredient>;
      const item = typeof ing.item === 'string' ? ing.item.trim() : '';
      if (!item) return null;
      return {
        id: typeof ing.id === 'string' && ing.id.trim() ? ing.id.trim() : randomUUID(),
        amount: typeof ing.amount === 'string' ? ing.amount.trim() : '',
        unit: typeof ing.unit === 'string' ? ing.unit.trim() : '',
        item,
      };
    })
    .filter((ing): ing is Ingredient => ing !== null);
}

function buildRecipe(input: RecipeInput, userId: string, existing?: Recipe): Recipe {
  const now = new Date().toISOString();
  const title = (input.title ?? existing?.title ?? '').trim();
  const category =
    input.category && VALID_CATEGORIES.has(input.category)
      ? input.category
      : existing?.category ?? 'Dinner';
  const difficulty =
    input.difficulty && VALID_DIFFICULTIES.has(input.difficulty)
      ? input.difficulty
      : existing?.difficulty ?? 'Medium';

  const tags = Array.isArray(input.tags)
    ? Array.from(
        new Set(
          input.tags
            .map((t) => (typeof t === 'string' ? t.trim().toLowerCase() : ''))
            .filter(Boolean)
        )
      ).slice(0, 12)
    : existing?.tags ?? [];

  const steps = Array.isArray(input.steps)
    ? input.steps
        .map((s) => (typeof s === 'string' ? s.trim() : ''))
        .filter(Boolean)
    : existing?.steps ?? [];

  return {
    id: existing?.id ?? randomUUID(),
    userId,
    title,
    description:
      typeof input.description === 'string'
        ? input.description.trim()
        : existing?.description ?? '',
    category,
    difficulty,
    prepTime: sanitizeNumber(input.prepTime, existing?.prepTime ?? 10, 0, 1440),
    cookTime: sanitizeNumber(input.cookTime, existing?.cookTime ?? 20, 0, 2880),
    servings: sanitizeNumber(input.servings, existing?.servings ?? 4, 1, 100),
    rating: sanitizeNumber(input.rating, existing?.rating ?? 0, 0, 5),
    favorite: typeof input.favorite === 'boolean' ? input.favorite : existing?.favorite ?? false,
    tags,
    ingredients: input.ingredients ? normalizeIngredients(input.ingredients) : existing?.ingredients ?? [],
    steps,
    notes: typeof input.notes === 'string' ? input.notes.trim() : existing?.notes ?? '',
    imageUrl:
      typeof input.imageUrl === 'string'
        ? input.imageUrl.trim() || undefined
        : existing?.imageUrl,
    sourceUrl:
      typeof input.sourceUrl === 'string'
        ? input.sourceUrl.trim() || undefined
        : existing?.sourceUrl,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
}

app.http('health', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'health',
  handler: withErrorHandling('health', async (request: HttpRequest) => {
    const store = getRecipeStore();
    const user = await resolveAuthenticatedUser(request);
    return jsonResponse({
      status: 'ok',
      storage: store.backend,
      authMode: 'entra-external-id',
      authenticated: user.isAuthenticated,
    });
  }),
});

app.http('recipesList', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'recipes',
  handler: withErrorHandling('recipesList', async (request: HttpRequest) => {
    const user = await resolveAuthenticatedUser(request);
    if (!user.isAuthenticated) {
      return jsonResponse({ error: 'Please sign in to view your recipes.' }, 401);
    }

    const store = getRecipeStore();
    let recipes = await store.listByUser(user.userId);

    const q = request.query.get('q')?.trim().toLowerCase();
    const category = request.query.get('category')?.trim();
    const favorite = request.query.get('favorite');

    if (category && category !== 'All') {
      recipes = recipes.filter((r) => r.category === category);
    }
    if (favorite === 'true') {
      recipes = recipes.filter((r) => r.favorite);
    }
    if (q) {
      recipes = recipes.filter(
        (r) =>
          r.title.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q) ||
          r.tags.some((t) => t.toLowerCase().includes(q)) ||
          r.ingredients.some((i) => i.item.toLowerCase().includes(q))
      );
    }

    return jsonResponse({
      storage: store.backend,
      user,
      recipes,
    });
  }),
});

app.http('recipesGet', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'recipes/{id}',
  handler: withErrorHandling('recipesGet', async (request: HttpRequest) => {
    const user = await resolveAuthenticatedUser(request);
    if (!user.isAuthenticated) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const id = request.params.id;
    if (!id) return jsonResponse({ error: 'Recipe ID is required.' }, 400);

    const store = getRecipeStore();
    const recipe = await store.getById(user.userId, id);
    if (!recipe) return jsonResponse({ error: 'Recipe not found.' }, 404);

    return jsonResponse(recipe);
  }),
});

app.http('recipesCreate', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'recipes',
  handler: withErrorHandling('recipesCreate', async (request: HttpRequest) => {
    const user = await resolveAuthenticatedUser(request);
    if (!user.isAuthenticated) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    let body: RecipeInput;
    try {
      body = (await request.json()) as RecipeInput;
    } catch (error) {
      // request.json() delegates to Node's fetch Request.json(), which rejects with SyntaxError
      // for a malformed or empty body: a client error, so 400 is the right answer. Anything
      // else (body already read, stream aborted) is unexpected and goes to withErrorHandling.
      if (error instanceof SyntaxError) return jsonResponse({ error: 'Invalid JSON body.' }, 400);
      throw error;
    }

    if (!body?.title || !body.title.trim()) {
      return jsonResponse({ error: 'Recipe title is required.' }, 400);
    }

    const store = getRecipeStore();
    const recipe = buildRecipe(body, user.userId);
    const saved = await store.upsert(recipe);

    return jsonResponse(saved, 201);
  }),
});

app.http('recipesUpdate', {
  methods: ['PUT'],
  authLevel: 'anonymous',
  route: 'recipes/{id}',
  handler: withErrorHandling('recipesUpdate', async (request: HttpRequest) => {
    const user = await resolveAuthenticatedUser(request);
    if (!user.isAuthenticated) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const id = request.params.id;
    if (!id) return jsonResponse({ error: 'Recipe ID is required.' }, 400);

    let body: RecipeInput;
    try {
      body = (await request.json()) as RecipeInput;
    } catch (error) {
      // request.json() delegates to Node's fetch Request.json(), which rejects with SyntaxError
      // for a malformed or empty body: a client error, so 400 is the right answer. Anything
      // else (body already read, stream aborted) is unexpected and goes to withErrorHandling.
      if (error instanceof SyntaxError) return jsonResponse({ error: 'Invalid JSON body.' }, 400);
      throw error;
    }

    const store = getRecipeStore();
    const existing = await store.getById(user.userId, id);
    if (!existing) return jsonResponse({ error: 'Recipe not found.' }, 404);

    const updated = buildRecipe(body, user.userId, existing);
    if (!updated.title) {
      return jsonResponse({ error: 'Recipe title is required.' }, 400);
    }

    const saved = await store.upsert(updated);
    return jsonResponse(saved);
  }),
});

app.http('recipesDelete', {
  methods: ['DELETE'],
  authLevel: 'anonymous',
  route: 'recipes/{id}',
  handler: withErrorHandling('recipesDelete', async (request: HttpRequest) => {
    const user = await resolveAuthenticatedUser(request);
    if (!user.isAuthenticated) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    const id = request.params.id;
    if (!id) return jsonResponse({ error: 'Recipe ID is required.' }, 400);

    const store = getRecipeStore();
    const deleted = await store.delete(user.userId, id);
    if (!deleted) return jsonResponse({ error: 'Recipe not found.' }, 404);

    return jsonResponse({ deleted: true, id });
  }),
});

app.http('recipesImport', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'recipes/import',
  handler: withErrorHandling('recipesImport', async (request: HttpRequest) => {
    const user = await resolveAuthenticatedUser(request);
    if (!user.isAuthenticated) {
      return jsonResponse({ error: 'Authentication required.' }, 401);
    }

    let payload: unknown;
    try {
      payload = await request.json();
    } catch (error) {
      // request.json() delegates to Node's fetch Request.json(), which rejects with SyntaxError
      // for a malformed or empty body: a client error, so 400 is the right answer. Anything
      // else (body already read, stream aborted) is unexpected and goes to withErrorHandling.
      if (error instanceof SyntaxError) return jsonResponse({ error: 'Invalid JSON body.' }, 400);
      throw error;
    }

    const rawList = Array.isArray(payload)
      ? payload
      : Array.isArray((payload as { recipes?: unknown })?.recipes)
      ? (payload as { recipes: unknown[] }).recipes
      : null;

    if (!rawList) {
      return jsonResponse({ error: 'Expected an array of recipes.' }, 400);
    }

    const store = getRecipeStore();
    const imported: Recipe[] = [];

    for (const item of rawList.slice(0, 100)) {
      const input = item as RecipeInput;
      if (!input?.title || !input.title.trim()) continue;
      const saved = await store.upsert(buildRecipe(input, user.userId));
      imported.push(saved);
    }

    return jsonResponse({ importedCount: imported.length, recipes: imported }, 201);
  }),
});
