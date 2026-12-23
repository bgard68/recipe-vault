import {
  RECIPE_CATEGORIES,
  RECIPE_DIFFICULTIES,
  type Ingredient,
  type Recipe,
  type RecipeCategory,
  type RecipeDifficulty,
} from '../types/recipe.ts';
import { RECIPE_LIMITS } from '../utils/pastedLimits.ts';
import { isPhotoId } from '../utils/photoFormat.ts';

// Browser-only storage holds data the API never saw: imported files and whatever is already in
// localStorage. The UI assumes every Recipe field has its type (recipe.category.toLowerCase(),
// recipe.tags.length, ...), so one record with a missing field used to crash the page on every
// load. Everything from those sources goes through here first. The defaults and ranges are the
// API's (server/src/RecipeVault.Domain/Recipes/RecipeRules.cs), so both modes agree;
// test/apiLimits.test.mjs reads that file and fails when they differ.

const DEFAULT_CATEGORY: RecipeCategory = 'Dinner';
const DEFAULT_DIFFICULTY: RecipeDifficulty = 'Medium';

type Raw = Record<string, unknown>;

function isObject(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

function number(value: unknown, fallback: number, { min, max }: { min: number; max: number }): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map(text).filter((s) => s.length > 0) : [];
}

function optionalUrl(value: unknown): string | undefined {
  const url = text(value);
  return url ? url : undefined;
}

function timestamp(value: unknown, fallback: string): string {
  const s = text(value);
  return s && !Number.isNaN(Date.parse(s)) ? s : fallback;
}

/**
 * The ingredient's text comes from `item`, or from `name` (common in other apps' exports) when
 * `item` is blank, as in the API; entries with neither are dropped.
 */
export function sanitizeIngredients(value: unknown, makeId: () => string): Ingredient[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown) => {
    if (!isObject(entry)) return [];
    const item = text(entry.item) || text(entry.name);
    if (!item) return [];
    return [{ id: text(entry.id) || makeId(), amount: text(entry.amount), unit: text(entry.unit), item }];
  });
}

/**
 * A complete, well-typed Recipe from untrusted data, or null when it has no title (the one
 * field the API also refuses to do without). `ids` supplies the recipe's id and owner when the
 * record is new (an import) and fills in missing ingredient ids.
 */
export function sanitizeRecipe(
  value: unknown,
  ids: { recipeId: () => string; ingredientId: () => string; userId: string },
  now: string
): Recipe | null {
  if (!isObject(value)) return null;
  const title = text(value.title);
  if (!title) return null;

  const tags = [...new Set(strings(value.tags).map((t) => t.toLowerCase()))].slice(0, RECIPE_LIMITS.MaxTags);
  const createdAt = timestamp(value.createdAt, now);
  return {
    id: text(value.id) || ids.recipeId(),
    userId: ids.userId,
    title,
    description: text(value.description),
    category: oneOf(value.category, RECIPE_CATEGORIES, DEFAULT_CATEGORY),
    difficulty: oneOf(value.difficulty, RECIPE_DIFFICULTIES, DEFAULT_DIFFICULTY),
    prepTime: number(value.prepTime, 10, RECIPE_LIMITS.PrepTime),
    cookTime: number(value.cookTime, 20, RECIPE_LIMITS.CookTime),
    servings: number(value.servings, 4, RECIPE_LIMITS.Servings),
    rating: number(value.rating, 0, { min: 0, max: 5 }),
    favorite: value.favorite === true,
    tags,
    ingredients: sanitizeIngredients(value.ingredients, ids.ingredientId),
    steps: strings(value.steps),
    notes: text(value.notes),
    imageUrl: optionalUrl(value.imageUrl),
    sourceUrl: optionalUrl(value.sourceUrl),
    photo: isPhotoId(value.photo) ? value.photo : undefined,
    createdAt,
    updatedAt: timestamp(value.updatedAt, createdAt),
    // Every field, the optional ones too: a new one left out here does not compile.
  } satisfies Record<keyof Recipe, unknown>;
}
