import { parsePastedIngredient } from './pastedAmount';
import { PASTE_LIMITS, RECIPE_LIMITS } from './pastedLimits';
import { emptyParts, isGroupHeading, isIngredientGroup, type PastedParts } from './pastedParts';
import { cleanFieldLines, cleanMarkupLines, cleanText } from './pastedText';
import { parseMinutes, parseServings } from './pastedTimes';

// Reads a schema.org Recipe from untrusted JSON-LD. Parsed objects are only ever read, by the
// property names written here and only when they are the object's own; none is copied or merged.

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(object: JsonObject, name: string): unknown {
  return Object.prototype.hasOwnProperty.call(object, name) ? object[name] : undefined;
}

/** True when arrays and objects nest deeper than allowed. Checked before parsing, which recurses in some browsers. */
function nestsTooDeep(json: string): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
    } else if (c === '{' || c === '[') {
      if (++depth > PASTE_LIMITS.jsonDepth) return true;
    } else if (c === '}' || c === ']') {
      depth--;
    }
  }
  return false;
}

function tryParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch (err) {
    // JSON.parse throws SyntaxError for text that is not JSON, which any paste can be; the caller
    // tells the user. Anything else is a bug and is rethrown.
    if (!(err instanceof SyntaxError)) throw err;
    return undefined;
  }
}

/** The text without the CDATA comments some sites put around a script: '//<![CDATA[' ... '//]]>'. */
export function withoutCdata(text: string): string {
  const inner = text.trim();
  const open = /^(?:\/\/|\/\*)?\s*<!\[CDATA\[\s*(?:\*\/)?/.exec(inner);
  if (!open) return inner;
  // The closing mark is short, so only the end of the text is searched for it.
  const tailAt = Math.max(open[0].length, inner.length - 40);
  return (inner.slice(open[0].length, tailAt) + inner.slice(tailAt).replace(/(?:\/\/|\/\*)?\s*\]\]>\s*(?:\*\/)?$/, '')).trim();
}

/** The parsed value, or undefined for broken or too deeply nested JSON. */
export function parseJson(script: string): unknown {
  const json = withoutCdata(script);
  if (nestsTooDeep(json)) return undefined;
  // Many sites leave raw line breaks inside strings, which JSON does not allow.
  return tryParse(json) ?? tryParse(json.replace(/[\u0000-\u001F]/g, ' '));
}

/** Counts down the JSON values that may still be looked at, over a whole paste. */
export interface NodeBudget {
  left: number;
}

/** The value's items (a single value is one item), as far as the budget reaches. */
function* items(value: unknown, budget: NodeBudget): Generator<unknown> {
  if (value === undefined || value === null) return;
  for (const item of Array.isArray(value) ? value : [value]) {
    if (budget.left-- <= 0) return;
    yield item;
  }
}

function isRecipe(node: JsonObject): boolean {
  const type = own(node, '@type');
  const names: unknown[] = Array.isArray(type) ? type.slice(0, 20) : [type];
  return names.some((name) => typeof name === 'string' && /^(?:https?:\/\/schema\.org\/|schema:)?Recipe$/.test(name));
}

/** The Recipe nodes in a document: the value itself, and those in arrays, @graph and mainEntity. */
export function findRecipes(document: unknown, budget: NodeBudget): JsonObject[] {
  const recipes: JsonObject[] = [];
  const queue: unknown[] = [document];
  for (let next = 0; next < queue.length; next++) {
    const node = queue[next];
    if (Array.isArray(node)) {
      for (const item of items(node, budget)) queue.push(item);
    } else if (isObject(node)) {
      if (isRecipe(node)) recipes.push(node);
      for (const name of ['@graph', 'mainEntity']) {
        for (const item of items(own(node, name), budget)) queue.push(item);
      }
    }
  }
  return recipes;
}

/** A string or number as raw text; for an object, its text-like property; else ''. */
function rawText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (!isObject(value)) return '';
  for (const name of ['text', 'name', '@value']) {
    const text = own(value, name);
    if (typeof text === 'string' && text) return text;
  }
  return '';
}

/** A QuantitativeValue or PropertyValue as it would be written: '2 cups flour'. Other values as rawText. */
function quantityText(value: unknown): string {
  if (!isObject(value) || own(value, 'value') === undefined) return rawText(value);
  return [own(value, 'value'), own(value, 'unitText'), own(value, 'name')].map(rawText).filter(Boolean).join(' ');
}

/** What a nested list, ItemList, HowToSection or ListItem holds, or undefined for any other value. */
function innerItems(value: unknown): unknown {
  if (Array.isArray(value)) return value;
  return isObject(value) ? (own(value, 'itemListElement') ?? own(value, 'item')) : undefined;
}

/** The first text in the value. */
function textOf(value: unknown, budget: NodeBudget): string {
  for (const item of items(value, budget)) {
    const text = cleanText(rawText(item));
    if (text) return text;
  }
  return '';
}

/** Adds ingredients or steps up to `max`, counting group headings instead of adding them. */
function addLines(parts: PastedParts, field: 'ingredients' | 'steps', lines: string[], max: number): void {
  const isHeading = field === 'ingredients' ? isIngredientGroup : isGroupHeading;
  for (const line of lines) {
    if (parts[field].length >= max) return;
    if (isHeading(line)) parts.groupHeadings++;
    else parts[field].push(line);
  }
}

/**
 * The ingredients in one text of a list. That is one, line breaks and all, unless its markup makes
 * lines that each have an amount of their own: any other line may go on with the one before it.
 */
function listedIngredients(raw: string): string[] {
  const lines = cleanMarkupLines(raw);
  if (lines.length > 1 && lines.every((line) => parsePastedIngredient(line).amount !== '')) return lines;
  return [cleanText(raw)].filter(Boolean);
}

function readIngredients(parts: PastedParts, value: unknown, budget: NodeBudget): void {
  const max = RECIPE_LIMITS.MaxIngredients + 1;
  // One text may hold the whole list; in a list, each text is usually one ingredient.
  const linesOf = Array.isArray(value) && value.length > 1 ? listedIngredients : cleanFieldLines;
  for (const item of items(value, budget)) {
    if (parts.ingredients.length >= max) return;
    const inner = innerItems(item);
    if (inner !== undefined) readIngredients(parts, inner, budget);
    else addLines(parts, 'ingredients', linesOf(quantityText(item)), max);
  }
}

/** Instructions as text, a HowToStep, or a HowToSection holding more. The JSON's depth is already capped. */
function readSteps(parts: PastedParts, value: unknown, budget: NodeBudget): void {
  const max = RECIPE_LIMITS.MaxSteps + 1;
  for (const item of items(value, budget)) {
    if (parts.steps.length >= max) return;
    const inner = innerItems(item);
    const isSection = isObject(item) && own(item, '@type') === 'HowToSection';
    const hasOwnText = isObject(item) && !isSection && own(item, 'text');
    if (inner !== undefined && !hasOwnText) {
      if (isSection && rawText(item)) parts.groupHeadings++;
      readSteps(parts, inner, budget);
    } else {
      const lines = cleanFieldLines(rawText(item)).map((line) => line.replace(/^(?:step )?\d{1,3}[.):] /i, ''));
      addLines(parts, 'steps', lines, max);
    }
  }
}

function readKeywords(value: unknown, budget: NodeBudget): string[] {
  const keywords: string[] = [];
  for (const item of items(value, budget)) {
    for (const word of cleanText(rawText(item)).split(',', PASTE_LIMITS.keywords)) {
      if (keywords.length >= PASTE_LIMITS.keywords) return keywords;
      keywords.push(word.trim());
    }
  }
  return keywords;
}

/** Links given as text or as an object with one of `names`. */
function readLinks(value: unknown, names: string[], budget: NodeBudget): string[] {
  const links: string[] = [];
  for (const item of items(value, budget)) {
    if (links.length >= 20) break;
    const link = isObject(item) ? names.map((name) => own(item, name)).find((l) => typeof l === 'string') : item;
    if (typeof link === 'string' && link.trim()) links.push(link);
  }
  return links;
}

function readServings(value: unknown, budget: NodeBudget): number | undefined {
  const yields: string[] = [];
  for (const item of items(value, budget)) {
    if (yields.length >= 20) break;
    yields.push(cleanText(quantityText(item)));
  }
  return parseServings(yields) ?? undefined;
}

export function readRecipe(recipe: JsonObject, budget: NodeBudget): PastedParts {
  const parts = emptyParts();
  const minutes = (name: string) => parseMinutes(textOf(own(recipe, name), budget)) ?? undefined;

  parts.title = textOf(own(recipe, 'name'), budget) || textOf(own(recipe, 'headline'), budget);
  parts.description = textOf(own(recipe, 'description'), budget);
  parts.prepMinutes = minutes('prepTime');
  parts.cookMinutes = minutes('cookTime');
  parts.totalMinutes = minutes('totalTime');
  parts.servings = readServings(own(recipe, 'recipeYield') ?? own(recipe, 'yield'), budget);
  // Not a schema.org property, but unmistakable where a site adds it.
  parts.difficulty = textOf(own(recipe, 'difficulty'), budget);
  parts.keywords = readKeywords(own(recipe, 'keywords'), budget);
  parts.categories = readKeywords(own(recipe, 'recipeCategory'), budget);
  parts.imageLinks = readLinks(own(recipe, 'image'), ['url', 'contentUrl'], budget);
  parts.sourceLinks = [
    ...readLinks(own(recipe, 'url'), ['@id', 'url'], budget),
    ...readLinks(own(recipe, 'mainEntityOfPage'), ['@id', 'url'], budget),
  ];

  readIngredients(parts, own(recipe, 'recipeIngredient'), budget);
  if (parts.ingredients.length === 0) readIngredients(parts, own(recipe, 'ingredients'), budget);
  readSteps(parts, own(recipe, 'recipeInstructions'), budget);
  parts.cutShort = budget.left <= 0;
  return parts;
}
