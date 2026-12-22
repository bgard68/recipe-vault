import type { PastedRecipeResult } from '../types/pastedRecipe';
import { findRecipes, parseJson, readRecipe, withoutCdata, type NodeBudget } from './pastedJsonLd';
import { PASTE_LIMITS } from './pastedLimits';
import { buildDraft, type PastedParts } from './pastedParts';
import { readPlainText } from './pastedPlainText';

const refuse = (message: string): PastedRecipeResult => ({ ok: false, message });

function isTooLarge(input: string): boolean {
  // A code unit takes one to three UTF-8 bytes, so most pastes need no encoding to tell.
  if (input.length > PASTE_LIMITS.inputBytes) return true;
  if (input.length * 3 <= PASTE_LIMITS.inputBytes) return false;
  return new TextEncoder().encode(input).length > PASTE_LIMITS.inputBytes;
}

/** The contents of a page's JSON-LD script blocks. Scanned forward once, so it stays linear. */
function jsonLdBlocks(html: string): string[] {
  const blocks: string[] = [];
  const open = /<script(?=[\s/>])/gi;
  const close = /<\/script/gi;
  while (blocks.length < PASTE_LIMITS.scriptBlocks && open.exec(html)) {
    const tagEnd = html.indexOf('>', open.lastIndex);
    if (tagEnd < 0) break;
    close.lastIndex = tagEnd;
    const end = close.exec(html);
    if (!end) break;
    if (html.slice(open.lastIndex, tagEnd).toLowerCase().includes('application/ld+json')) {
      blocks.push(html.slice(tagEnd + 1, end.index));
    }
    open.lastIndex = close.lastIndex;
  }
  return blocks;
}

/** The first recipe that has ingredients or steps, else the first one, else null. */
function readJsonLd(documents: unknown[]): PastedParts | null {
  const budget: NodeBudget = { left: PASTE_LIMITS.jsonNodes };
  const recipes = documents.flatMap((document) => findRecipes(document, budget));
  let first: PastedParts | null = null;
  for (const recipe of recipes.slice(0, 10)) {
    const parts = readRecipe(recipe, budget);
    parts.moreRecipes = recipes.length > 1;
    if (parts.ingredients.length > 0 || parts.steps.length > 0) return parts;
    first ??= parts;
  }
  return first;
}

/**
 * Reads a recipe from pasted text: schema.org JSON-LD, a page's HTML source holding it, or plain
 * text copied from a page. The paste is untrusted. The result is plain text within the API's
 * limits, for the user to check in the form; nothing in the paste is run, loaded or rendered, and
 * it never throws. Only the ingredient ids are random (makeId).
 */
export function parsePastedRecipe(input: string): PastedRecipeResult {
  if (typeof input !== 'string') return refuse('Paste a recipe first.');
  if (isTooLarge(input)) return refuse('That is too much text to read (the limit is 2 MB). Paste only the recipe.');
  const text = input.trim();
  if (!text) return refuse('Paste a recipe first.');

  if (/^(?:\{\s*["}]|\[\s*[[{"\]])/.test(withoutCdata(text))) {
    const document = parseJson(text);
    if (document === undefined) {
      return refuse("That looks like recipe data, but it is broken and could not be read. Copy the recipe's text from the page instead.");
    }
    const parts = readJsonLd([document]);
    return parts ? buildDraft(parts) : refuse("No recipe was found in that data. Copy the recipe's text from the page instead.");
  }

  const blocks = jsonLdBlocks(text);
  if (blocks.length > 0 || /<(?:!doctype|html|head|body)\b/i.test(text)) {
    const parts = readJsonLd(blocks.map(parseJson));
    return parts
      ? buildDraft(parts)
      : refuse("No recipe data was found in that page source. Copy the recipe's text from the page instead.");
  }

  return buildDraft(readPlainText(text));
}
