import type { PastedRecipeResult } from '../types/pastedRecipe';
import type { RecipeCategory, RecipeDifficulty } from '../types/recipe';
import { safeExternalUrl } from './format';
import { parsePastedIngredient } from './pastedAmount';
import { MAX_SAVE_BYTES, PASTE_LIMITS, RECIPE_LIMITS } from './pastedLimits';
import { cleanText, decodeEntities, shorten } from './pastedText';

type Draft = Extract<PastedRecipeResult, { ok: true }>['draft'];

/** What a reader found. Texts are cleaned (pastedText.ts) but not yet held to any limit. */
export interface PastedParts {
  title: string;
  description: string;
  /** At most MaxIngredients + 1 lines: the extra one says there were more. */
  ingredients: string[];
  /** At most MaxSteps + 1, for the same reason. */
  steps: string[];
  notes: string[];
  keywords: string[];
  categories: string[];
  difficulty: string;
  prepMinutes?: number;
  cookMinutes?: number;
  totalMinutes?: number;
  servings?: number;
  /** Links as pasted; the first acceptable one is kept. */
  imageLinks: string[];
  sourceLinks: string[];
  groupHeadings: number;
  storyLeftOut: boolean;
  /** Lines were left out that may have been ingredients or steps. */
  linesSkipped: boolean;
  /** Where the ingredients or steps begin was worked out, as no heading said so. */
  headingsGuessed: boolean;
  moreRecipes: boolean;
  cutShort: boolean;
}

export function emptyParts(): PastedParts {
  return {
    title: '',
    description: '',
    ingredients: [],
    steps: [],
    notes: [],
    keywords: [],
    categories: [],
    difficulty: '',
    imageLinks: [],
    sourceLinks: [],
    groupHeadings: 0,
    storyLeftOut: false,
    linesSkipped: false,
    headingsGuessed: false,
    moreRecipes: false,
    cutShort: false,
  };
}

/** 'For the sauce:' names a group; the app has no groups. */
export function isGroupHeading(line: string): boolean {
  return line.length <= 60 && line.endsWith(':') && !/^\d/.test(line);
}

/** The same among ingredients, where 'For the filling' needs no colon. Steps can start that way. */
export function isIngredientGroup(line: string): boolean {
  return isGroupHeading(line) || (line.length <= 40 && /^for the(?: [^\s\d,;()]+){1,4}$/i.test(line));
}

const CATEGORY_WORDS = new Map<string, RecipeCategory>([
  ['breakfast', 'Breakfast'], ['brunch', 'Breakfast'], ['lunch', 'Lunch'],
  ['dinner', 'Dinner'], ['supper', 'Dinner'], ['main', 'Dinner'], ['mains', 'Dinner'],
  ['main course', 'Dinner'], ['main dish', 'Dinner'], ['entree', 'Dinner'], ['entr\u00E9e', 'Dinner'],
  ['dessert', 'Dessert'], ['desserts', 'Dessert'], ['snack', 'Snack'], ['snacks', 'Snack'],
  ['drink', 'Drink'], ['drinks', 'Drink'], ['beverage', 'Drink'], ['beverages', 'Drink'],
  ['cocktail', 'Drink'], ['cocktails', 'Drink'], ['smoothie', 'Drink'], ['smoothies', 'Drink'],
  ['baking', 'Baking'], ['bread', 'Baking'], ['breads', 'Baking'], ['baked goods', 'Baking'],
  ['side', 'Side'], ['sides', 'Side'], ['side dish', 'Side'], ['side dishes', 'Side'],
]);

/** The category, only when the words name exactly one. */
function categoryOf(texts: string[]): RecipeCategory | undefined {
  const words = shorten(texts.join(','), 500).toLowerCase().split(/[,;/|&]| and /);
  const found = new Set(words.flatMap((word) => CATEGORY_WORDS.get(word.trim()) ?? []));
  return found.size === 1 ? [...found][0] : undefined;
}

const DIFFICULTY_WORDS = new Map<string, RecipeDifficulty>([
  ['easy', 'Easy'], ['medium', 'Medium'], ['moderate', 'Medium'], ['intermediate', 'Medium'],
  ['hard', 'Hard'], ['difficult', 'Hard'], ['advanced', 'Hard'],
]);

/** The link as the API stores it when it is an https link without sign-in details, else undefined. */
function acceptableLink(raw: string): string | undefined {
  const { MaxUrlLength } = RECIPE_LIMITS;
  if (raw.length > MaxUrlLength * 2) return undefined;
  const typed = decodeEntities(raw.trim());
  // new URL quietly drops tabs and line breaks, so a link holding one is not what it looks like.
  if (typed.length > MaxUrlLength || /[\s\p{C}\\<>"]/u.test(typed)) return undefined;
  const href = safeExternalUrl(typed);
  if (!href || href.length > MaxUrlLength) return undefined;
  const url = new URL(href);
  return url.protocol === 'https:' && !url.username && !url.password ? href : undefined;
}

/** Collects warnings, each once, in the order they come up. */
type Warn = (warning: string) => void;

function firstLink(links: string[], warn: Warn): string | undefined {
  for (const link of links) {
    const accepted = acceptableLink(link);
    if (accepted) return accepted;
  }
  if (links.length > 0) warn('A link was left out: only complete https links are accepted.');
  return undefined;
}

function inRange(value: number, { min, max }: { min: number; max: number }, warn: Warn, warning: string): number {
  if (value > max) warn(warning);
  return Math.min(max, Math.max(min, Math.round(value)));
}

function addTimes(draft: Draft, parts: PastedParts, warn: Warn): void {
  const { totalMinutes: total } = parts;
  let { prepMinutes: prep, cookMinutes: cook } = parts;
  // Sites write 0 for a time that was never filled in, so two zeros say nothing beside a total.
  if (total !== undefined && total > 0 && !prep && !cook) {
    prep = 0;
    cook = total;
    warn('Only a total time was found, so it was used as the cook time.');
  } else if (total !== undefined && (prep === undefined) !== (cook === undefined)) {
    const other = total - (prep ?? cook!);
    // A total shorter than one of its parts is a mistake on the page: nothing follows from it.
    if (other >= 0) {
      prep ??= other;
      cook ??= other;
      warn('The missing prep or cook time was worked out from the total time.');
    }
  }
  const tooLong = 'A time was longer than a recipe can have and was shortened.';
  if (prep !== undefined) draft.prepTime = inRange(prep, RECIPE_LIMITS.PrepTime, warn, tooLong);
  if (cook !== undefined) draft.cookTime = inRange(cook, RECIPE_LIMITS.CookTime, warn, tooLong);
}

function addTags(draft: Draft, keywords: string[], warn: Warn): void {
  const tags = new Set<string>();
  let left = false;
  for (const keyword of keywords) {
    // Cleaned again once lower-cased: '&LT;' is only text, but '&lt;' is an entity.
    const tag = cleanText(keyword.toLowerCase()).replace(/ ?,/g, '').trim();
    if (!tag || tags.has(tag)) continue;
    if (tag.length > RECIPE_LIMITS.MaxTagLength || tags.size === RECIPE_LIMITS.MaxTags) left = true;
    else tags.add(tag);
  }
  if (tags.size > 0) draft.tags = [...tags];
  if (left) warn(`Some tags were left out: a recipe can have ${RECIPE_LIMITS.MaxTags}, of up to ${RECIPE_LIMITS.MaxTagLength} characters each.`);
}

function addIngredients(draft: Draft, lines: string[], warn: Warn): void {
  const { MaxIngredients, MaxIngredientFieldLength: max } = RECIPE_LIMITS;
  if (lines.length === 0) {
    warn('No ingredients were found.');
    return;
  }
  if (lines.length > MaxIngredients) warn(`Only the first ${MaxIngredients} ingredients were kept.`);
  let shortened = 0;
  draft.ingredients = lines.slice(0, MaxIngredients).map((line) => {
    const { id, amount, unit, item } = parsePastedIngredient(line);
    if (item.length > max) shortened++;
    return { id, amount: shorten(amount, max), unit: shorten(unit, max), item: shorten(item, max) };
  });
  if (shortened > 0) warn(`${shortened} long ingredient${shortened === 1 ? ' was' : 's were'} shortened to ${max} characters.`);
}

function addSteps(draft: Draft, lines: string[], warn: Warn): void {
  const { MaxSteps, MaxStepLength } = RECIPE_LIMITS;
  if (lines.length === 0) {
    warn('No steps were found.');
    return;
  }
  if (lines.length > MaxSteps) warn(`Only the first ${MaxSteps} steps were kept.`);
  const kept = lines.slice(0, MaxSteps);
  const shortened = kept.filter((step) => step.length > MaxStepLength).length;
  draft.steps = kept.map((step) => shorten(step, MaxStepLength));
  if (shortened > 0) warn(`${shortened} long step${shortened === 1 ? ' was' : 's were'} shortened to ${MaxStepLength} characters.`);
}

function addTexts(draft: Draft, parts: PastedParts, warn: Warn): void {
  const { MaxTitleLength, MaxNotesLength, MaxDescriptionLength } = RECIPE_LIMITS;
  if (parts.title) {
    draft.title = shorten(parts.title, MaxTitleLength);
    if (parts.title.length > MaxTitleLength) warn(`The title was shortened to ${MaxTitleLength} characters.`);
  } else {
    warn('No title was found.');
  }

  const longest = Math.min(PASTE_LIMITS.descriptionLength, MaxDescriptionLength);
  if (parts.description && parts.description.length <= longest) draft.description = parts.description;
  if (parts.storyLeftOut || parts.description.length > longest) warn('A long description was left out.');

  const notes = parts.notes.join('\n');
  if (notes) draft.notes = shorten(notes, MaxNotesLength);
  if (notes.length > MaxNotesLength) warn(`The notes were shortened to ${MaxNotesLength} characters.`);
}

/**
 * The draft for the form, held to the API's limits. Warnings point the user at what to check;
 * they are not a record of everything left out. In particular, a time, yield, category or
 * difficulty that could not be read for certain stays unset without one (the form names those that
 * still show its defaults). Warnings are fixed texts and counts: pasted text never appears in one.
 */
export function buildDraft(parts: PastedParts): PastedRecipeResult {
  if (parts.ingredients.length === 0 && parts.steps.length === 0) {
    return {
      ok: false,
      message: 'No ingredients or steps were found. Paste the recipe with its headings, such as Ingredients and Instructions.',
    };
  }

  const draft: Draft = {};
  const warnings = new Set<string>();
  const warn: Warn = (warning) => warnings.add(warning);

  if (parts.cutShort) warn('The paste was very long, so its end was not read.');
  if (parts.moreRecipes) warn('More than one recipe was found; only one was read.');
  if (parts.headingsGuessed) warn('Some headings are missing, so check that the ingredients and steps are in the right place.');
  if (parts.linesSkipped) warn('Some lines that may belong to the recipe were left out; compare it with the page.');
  addTexts(draft, parts, warn);
  addIngredients(draft, parts.ingredients, warn);
  addSteps(draft, parts.steps, warn);
  if (parts.groupHeadings > 0) {
    warn(`${parts.groupHeadings} group heading${parts.groupHeadings === 1 ? ' was' : 's were'} left out.`);
  }
  addTimes(draft, parts, warn);
  if (parts.servings !== undefined) {
    draft.servings = inRange(parts.servings, RECIPE_LIMITS.Servings, warn, `The servings were lowered to ${RECIPE_LIMITS.Servings.max}, the most a recipe can have.`);
  }
  addTags(draft, parts.keywords, warn);

  const category = categoryOf(parts.categories);
  if (category) draft.category = category;
  const difficulty = DIFFICULTY_WORDS.get(parts.difficulty.toLowerCase());
  if (difficulty) draft.difficulty = difficulty;

  const imageUrl = firstLink(parts.imageLinks, warn);
  if (imageUrl) draft.imageUrl = imageUrl;
  const sourceUrl = firstLink(parts.sourceLinks, warn);
  if (sourceUrl) draft.sourceUrl = sourceUrl;

  if (new TextEncoder().encode(JSON.stringify(draft)).length > MAX_SAVE_BYTES) {
    warn('This recipe is too large to save as it is; shorten its notes or steps first.');
  }
  return { ok: true, draft, warnings: [...warnings] };
}
