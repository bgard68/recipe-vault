// test/parsePastedRecipeValues.test.mjs reads scaleAmount from here. The app imports scaleIngredient.ts.
export { scaleAmount } from './scaleIngredient';

/** One quantity: an integer, a decimal, a fraction like "1/2" or a mixed one like "1 1/2"; else null. */
export function parseQuantity(input: string): number | null {
  const mixed = input.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    return den > 0 ? whole + num / den : null;
  }

  const fraction = input.match(/^(\d+)\/(\d+)$/);
  if (fraction) {
    const num = Number(fraction[1]);
    const den = Number(fraction[2]);
    return den > 0 ? num / den : null;
  }

  if (/^\d+(\.\d+)?$/.test(input)) {
    return Number(input);
  }

  return null;
}

const FRACTIONS: Array<{ value: number; symbol: string }> = [
  { value: 1 / 16, symbol: '1/16' },
  { value: 0.125, symbol: '1/8' },
  { value: 1 / 6, symbol: '1/6' },
  { value: 3 / 16, symbol: '3/16' },
  { value: 0.25, symbol: '1/4' },
  { value: 1 / 3, symbol: '1/3' },
  { value: 0.375, symbol: '3/8' },
  { value: 0.5, symbol: '1/2' },
  { value: 0.625, symbol: '5/8' },
  { value: 2 / 3, symbol: '2/3' },
  { value: 0.75, symbol: '3/4' },
  { value: 5 / 6, symbol: '5/6' },
  { value: 0.875, symbol: '7/8' },
];

/**
 * The quantity as a cook reads it, never more than 2% off: a whole number or a fraction when one
 * is that near, else a decimal with as many digits as that takes.
 */
export function formatQuantity(value: number): string {
  const nearest = Math.round(value);
  if (Math.abs(value - nearest) <= Math.min(0.04, value * 0.02)) return String(nearest);

  const whole = Math.floor(value);
  for (const { value: part, symbol } of FRACTIONS) {
    if (Math.abs(value - whole - part) <= Math.min(0.01, value * 0.02)) {
      return whole > 0 ? `${whole} ${symbol}` : symbol;
    }
  }

  for (let digits = 2; digits < 6; digits++) {
    const rounded = Number(value.toFixed(digits));
    if (Math.abs(rounded - value) <= value * 0.01) return String(rounded);
  }
  return String(Number(value.toPrecision(2)));
}

export function formatMinutes(totalMinutes: number): string {
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins === 0 ? `${hrs} hr` : `${hrs} hr ${mins} min`;
}

export function parseIngredientLine(line: string, id: string) {
  const trimmed = line.trim();
  const match = trimmed.match(
    /^(\d+(?:\s+\d+\/\d+|\/\d+|\.\d+)?)\s*(tbsp|tsp|cups?|oz|lb|lbs|g|kg|ml|l|cloves?|cans?|bunch|fillets?|large|medium|small|pinch|dash|slices?)?\b\s*(.*)$/i
  );
  // The \b makes a unit end at a word boundary. Without it "2 large eggs" matched unit "l"
  // and item "arge eggs", and "2 lbs flour" matched "lb" + "s flour".

  if (match && match[3]) {
    return {
      id,
      amount: match[1].trim(),
      unit: (match[2] ?? '').trim(),
      item: match[3].trim(),
    };
  }

  return { id, amount: '', unit: '', item: trimmed };
}

export function makeId(prefix = 'id'): string {
  // randomUUID is there on https and localhost only, getRandomValues on every page.
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `${prefix}-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * The form's message for an http link, or undefined. New links must be https (the API refuses
 * http with "<field> must be an https URL."), but a link stored before that rule is resent
 * unchanged on every save and stays allowed, as on the server (RecipeLink.TryNormalize). Any
 * other bad value is left to the API to report.
 */
export function httpLinkError(label: string, value: string, stored?: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed === stored) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    // new URL throws TypeError for a string that is not an absolute URL: not an http link, so
    // not this check's business; the API refuses it with its own message. Anything else is a
    // bug and is rethrown.
    if (!(err instanceof TypeError)) throw err;
    return undefined;
  }
  if (parsed.protocol !== 'http:' || parsed.href === stored) return undefined;
  return `${label} must start with https:// - http links are not accepted.`;
}

/**
 * True for a string whose scheme is http. Tested on the text, not with new URL: the API's .NET
 * parser reads some hosts the browser's parser rejects (http://256.1.1.1, http://1.2.3.4.5) as
 * http and refuses them on a new recipe, so a parse-based check would let them fail an import.
 */
function isHttpLink(value: unknown): boolean {
  return typeof value === 'string' && /^http:/i.test(value.trim());
}

const LINK_FIELDS = ['imageUrl', 'sourceUrl'] as const;

/**
 * A recipe about to be saved as a new one (Duplicate, import) without its http links, and how
 * many were left out. The API refuses an http link on a new recipe; one stored before the
 * https-only rule would otherwise make the whole copy or import fail. Anything that is not an
 * object, or is an array, is returned as it is, for the API to judge.
 */
export function withoutHttpLinks<T>(recipe: T): { recipe: T; dropped: number } {
  if (typeof recipe !== 'object' || recipe === null || Array.isArray(recipe)) return { recipe, dropped: 0 };
  const copy: Record<string, unknown> = { ...(recipe as Record<string, unknown>) };
  let dropped = 0;
  for (const field of LINK_FIELDS) {
    if (isHttpLink(copy[field])) {
      delete copy[field];
      dropped++;
    }
  }
  return { recipe: copy as T, dropped };
}

/** Says that http links were left out, without a full stop. */
export const droppedLinksText = (dropped: number): string =>
  `${dropped} http link${dropped === 1 ? ' was' : 's were'} left out (links must be https)`;

/** The end of an import message when http links were left out, else ''. */
export const droppedLinksNote = (dropped: number): string => (dropped === 0 ? '' : ` - ${droppedLinksText(dropped)}`);

/** An http(s) link to render, or undefined. http stays allowed here: links saved before the
 * https-only rule must still open. */
export function safeExternalUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.toString()
      : undefined;
  } catch (err) {
    // new URL throws TypeError for a string that is not an absolute URL. Such a value is
    // simply not rendered as a link, the same outcome as a javascript: or data: URL above.
    // Anything else is a bug and is rethrown.
    if (!(err instanceof TypeError)) throw err;
    return undefined;
  }
}
