import type { Ingredient } from '../types/recipe';
import { makeId, parseIngredientLine } from './format';

// Reads the amounts in pasted ingredient lines, for the paste reader (cleaned text, pastedText.ts)
// and the form's quick-paste list (what the user typed, with single spaces). The app
// scales amounts, so a half-read one is worse than none: whatever is not read in full stays in
// the item, where the user sees the line as it was written.

const FRACTIONS = new Map([
  ['\u00BD', '1/2'], ['\u00BC', '1/4'], ['\u00BE', '3/4'], ['\u2153', '1/3'], ['\u2154', '2/3'],
  ['\u2155', '1/5'], ['\u2156', '2/5'], ['\u2157', '3/5'], ['\u2158', '4/5'], ['\u2159', '1/6'],
  ['\u215A', '5/6'], ['\u215B', '1/8'], ['\u215C', '3/8'], ['\u215D', '5/8'], ['\u215E', '7/8'],
]);

const SUPERSCRIPTS = '\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u2079';
const SUBSCRIPTS = '\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089';

/** The fraction characters as the app scales them: '1\u00BD' becomes '1 1/2', '1 / 2' becomes '1/2'. */
export function asciiFractions(text: string): string {
  return text
    .replace(
      /([\u2070\u00B9\u00B2\u00B3\u2074-\u2079]{1,2})[\u2044/]([\u2080-\u2089]{1,2})/g,
      (_, over: string, under: string) =>
        ` ${[...over].map((c) => SUPERSCRIPTS.indexOf(c)).join('')}/${[...under].map((c) => SUBSCRIPTS.indexOf(c)).join('')}`
    )
    .replace(/[\u00BC-\u00BE\u2153-\u215E]/g, (symbol, at: number, whole: string) => {
      const before = /[\d\u00BC-\u00BE\u2153-\u215E]/.test(whole.charAt(at - 1)) ? ' ' : '';
      const after = /\d/.test(whole.charAt(at + 1)) ? ' ' : '';
      return before + (FRACTIONS.get(symbol) ?? symbol) + after;
    })
    .replace(/(\d) ?[\u2044/] ?(?=\d)/g, '$1/')
    .replace(/(\d) (?:and|&) (?:a|one) half\b/gi, '$1 1/2')
    .trim();
}

export interface ReadNumber {
  text: string;
  value: number;
  end: number;
}

/** Measuring fractions. '10/12 prawns' and '16/20 shrimp' are counts and sizes instead. */
const DENOMINATORS = new Set([2, 3, 4, 5, 6, 8, 16]);

/**
 * The number at `from`: whole, decimal, fraction, or mixed ('1 1/2', '1-1/2', '1 and 1/2'). Null
 * when there is none, or when it could be read two ways ('1,000' or '1.250').
 */
function readNumber(text: string, from: number): ReadNumber | null {
  const pattern = /(\d{1,6})(?:[.,](\d{1,6})|\/(\d{1,2})|(?: (?:(?:and|&) )?|-)(\d{1,2})\/(\d{1,2}))?(?![\d/]|[.,]\d)/iy;
  pattern.lastIndex = from;
  const match = pattern.exec(text);
  if (!match) return null;
  const [, first, decimals, under, over, mixedUnder] = match;
  const end = pattern.lastIndex;
  if (decimals) {
    // Three decimals may as well be thousands, written the other country's way.
    if (decimals.length === 3 && Number(first) !== 0) return null;
    return { text: `${first}.${decimals}`, value: Number(`${first}.${decimals}`), end };
  }
  if (!under && !over) return { text: first, value: Number(first), end };

  const [top, bottom] = under ? [Number(first), Number(under)] : [Number(over), Number(mixedUnder)];
  if (top === 0 || top >= bottom || !DENOMINATORS.has(bottom)) return null;
  return under
    ? { text: `${first}/${under}`, value: top / bottom, end }
    : { text: `${first} ${over}/${mixedUnder}`, value: Number(first) + top / bottom, end };
}

/**
 * A number or a range such as '1-2', '1 to 2' or '1 or 2'; `value` is a range's upper end. Null when
 * a range's ends are the wrong way round, or so far apart that they are not a range ('1 - 14 oz can').
 */
export function readAmount(text: string, from: number): ReadNumber | null {
  const first = readNumber(text, from);
  if (!first) return null;
  const separator = / ?[-\u2013\u2014] ?| (?:to|or) /iy;
  separator.lastIndex = first.end;
  if (!separator.test(text)) return first;
  const second = readNumber(text, separator.lastIndex);
  if (!second) return first;
  if (second.value <= first.value || second.value > first.value * 4) return null;
  return { text: `${first.text}-${second.text}`, value: second.value, end: second.end };
}

/** Spelled-out units, in the short form the quick-paste list knows. */
const UNITS = new Map(
  Object.entries({
    tbsp: 'tbsp tbsps tbs tablespoon tablespoons',
    tsp: 'tsp tsps teaspoon teaspoons',
    cup: 'cup',
    cups: 'cups',
    oz: 'oz ounce ounces',
    lb: 'lb pound pounds',
    lbs: 'lbs',
    g: 'g gr gram grams gramme grammes',
    kg: 'kg kgs kilogram kilograms',
    ml: 'ml mls milliliter milliliters millilitre millilitres',
    l: 'l liter liters litre litres',
    clove: 'clove',
    cloves: 'cloves',
  }).flatMap(([unit, names]) => names.split(' ').map((name): [string, string] => [name, unit]))
);

/** A unit name right after a number, with or without a space. */
function readUnit(text: string): { unit: string; length: number } | null {
  const word = /^ ?([a-z]{1,12})\.?(?![a-z\d])/i.exec(text);
  const unit = word && UNITS.get(word[1].toLowerCase());
  return unit ? { unit, length: word[0].length } : null;
}

/** Things sold by size: in '1 14 oz can' the second number is the can's, not more to add. */
const PACKAGE =
  /\b(?:tin|can|jar|pack|packet|package|pkg|bag|box|bottle|carton|block|sachet|envelope|container|tub|stick|steak|fillet|filet|breast|sheet|tube|log|ball|loaf)(?:s|es)?\b/i;
const SIZE = /^ ?\d+(?:\.\d+)?[- ]?(?:inch|in\b|cm\b|mm\b|")/i;
/** Text that goes on with a number: ' plus 2', '/8', ', 3', '(or 2', ' .5'. */
const JOINED_NUMBER = /^ ?\(?(?:and|to|or|plus|[&+/,.\u2013\u2014-]) ?(?:a |one |about )?[\d\p{No}]/iu;
/** A second quantity later in the line: 'sugar plus 2 tbsp', 'milk or 1 cup cream', 'oil / 60 ml'. */
const ADDED_NUMBER = /(?:\b(?:plus|and|or)|[&+]| \/) ?(?:about )?\d/i;

/** True when the text after an amount shows that the amount was only part of it. */
function goesOn(rest: string): boolean {
  if (JOINED_NUMBER.test(rest) || ADDED_NUMBER.test(rest) || /^ ?%/.test(rest)) return true;
  return /^ ?[\d\p{No}]/u.test(rest) && !SIZE.test(rest) && !PACKAGE.test(rest);
}

/** '1 lb 8 oz': a second measure right after the first. '2% milk' after a unit is not one. */
function hasSecondMeasure(rest: string): boolean {
  const next = readNumber(rest, rest.startsWith(' ') ? 1 : 0);
  return next !== null && readUnit(rest.slice(next.end)) !== null;
}

/**
 * One ingredient. The split itself is parseIngredientLine's; this adds what
 * a copied page has and that does not read: fraction characters, ranges, and long unit names.
 */
export function parsePastedIngredient(line: string): Ingredient {
  const id = makeId('ing');
  const text = asciiFractions(line);
  const whole = { id, amount: '', unit: '', item: text };
  const amount = readAmount(text, 0);
  // '00 flour' is a kind of flour.
  if (!amount || amount.value === 0) return whole;

  const rest = text.slice(amount.end);
  const unit = readUnit(rest);
  // '12-inch tortilla' and '7up' start with a number that is not an amount.
  if (!unit && !/^[ (]/.test(rest)) return whole;
  const after = unit ? rest.slice(unit.length) : rest;
  if (unit) {
    if (JOINED_NUMBER.test(after) || ADDED_NUMBER.test(after) || hasSecondMeasure(after)) return whole;
    // '2 - 8 oz steaks' is two steaks, not a range.
    if (/-/.test(amount.text) && PACKAGE.test(after)) return whole;
  } else if (goesOn(rest)) {
    return whole;
  }

  const measured = unit ? `${unit.unit} ${after.replace(/^[, ]+/, '').replace(/^of /i, '')}` : rest;
  const split = parseIngredientLine(`1 ${measured}`, id);
  return split.amount === '1' ? { ...split, amount: amount.text } : whole;
}
