import type {
  Ingredient,
  RecipeCategory,
  RecipeDifficulty,
  RecipeInput,
} from '../types/recipe';

/** The recipe form's raw field values, as typed: numbers and tags are still text. */
export interface RecipeFormFields {
  title: string;
  description: string;
  category: RecipeCategory;
  difficulty: RecipeDifficulty;
  prepTime: string;
  cookTime: string;
  servings: string;
  rating: number;
  favorite: boolean;
  tagsInput: string;
  imageUrl: string;
  sourceUrl: string;
  notes: string;
  ingredients: Ingredient[];
  steps: string[];
}

/** The tags in the form's tag field: split on commas, lower-cased, without blanks or repeats. */
export function tagsFrom(tagsInput: string): string[] {
  return Array.from(
    new Set(
      tagsInput
        .split(',')
        .map((t) => t.trim().toLowerCase())
        .filter(Boolean)
    )
  );
}

/**
 * The recipe input the form sends, built from its raw fields: text is trimmed, blank
 * ingredients and steps are dropped, tags are read by tagsFrom,
 * numbers are clamped (times to 0 or more, servings to 1 or more), and blank URLs are sent as
 * '' - the API's "clear this link". An omitted field means "not sent" and the API keeps the old
 * link, so a user who emptied the field would see it come back.
 */
export function buildRecipeInput(fields: RecipeFormFields): RecipeInput {
  const cleanIngredients = fields.ingredients
    .map((i) => ({
      id: i.id,
      amount: i.amount.trim(),
      unit: i.unit.trim(),
      item: i.item.trim(),
    }))
    .filter((i) => i.item.length > 0);

  const cleanSteps = fields.steps.map((s) => s.trim()).filter(Boolean);

  return {
    title: fields.title.trim(),
    description: fields.description.trim(),
    category: fields.category,
    difficulty: fields.difficulty,
    prepTime: Math.max(0, Number(fields.prepTime) || 0),
    cookTime: Math.max(0, Number(fields.cookTime) || 0),
    servings: Math.max(1, Number(fields.servings) || 1),
    rating: fields.rating,
    favorite: fields.favorite,
    tags: tagsFrom(fields.tagsInput),
    ingredients: cleanIngredients,
    steps: cleanSteps,
    notes: fields.notes.trim(),
    imageUrl: fields.imageUrl.trim(),
    sourceUrl: fields.sourceUrl.trim(),
  };
}
