// Amounts and units on the shopping list: which ones may be added up, and how a total is written.
// Only exact conversions inside one system are known here. Anything else is never converted.
import { formatQuantity, parseQuantity } from './format';
import { asciiFractions } from './pastedAmount';

interface KnownUnit {
  name: string;
  system: string;
  /** How many of the system's smallest unit it holds. */
  size: number;
  /** What a cook recognises of it, simplest first: 1 is whole ones, 4 quarters, 10 tenths. */
  parts: number[];
  /** The same, where it comes first of two: '1/2 cup + 2 tbsp', but '1 lb 7 oz' in whole pounds. */
  leads?: number[];
  /** The least and the most (exclusive) written in it, when a smaller or larger unit can be used. */
  from?: number;
  below?: number;
}

/**
 * Largest first within each system, with the amounts a cook recognises. A total that is none of
 * them is written in two parts: '1 cup + 1 tsp', not '16 1/3 tbsp'.
 * - Cups and pounds in halves, thirds and quarters.
 * - Tablespoons from 1 up, in halves; 8 are half a cup.
 * - Teaspoons and ounces also in eighths, as nothing smaller could take the rest. 3 tsp are a tbsp.
 * - Metric as decimals and never in two parts; kilograms and liters from 1 up, with two at most.
 */
const KNOWN_UNITS: KnownUnit[] = [
  { name: 'cup', system: 'us-volume', size: 48, parts: [1, 2, 3, 4], leads: [1, 2, 3, 4] },
  { name: 'tbsp', system: 'us-volume', size: 3, parts: [1, 2], leads: [1], from: 1, below: 8 },
  { name: 'tsp', system: 'us-volume', size: 1, parts: [1, 2, 3, 4, 8], below: 3 },
  { name: 'kg', system: 'metric-weight', size: 1000, parts: [1, 10, 100], from: 1 },
  { name: 'g', system: 'metric-weight', size: 1, parts: [1, 10, 100] },
  { name: 'l', system: 'metric-volume', size: 1000, parts: [1, 10, 100], from: 1 },
  { name: 'ml', system: 'metric-volume', size: 1, parts: [1, 10, 100] },
  { name: 'lb', system: 'us-weight', size: 16, parts: [1, 2, 3, 4], leads: [1] },
  { name: 'oz', system: 'us-weight', size: 1, parts: [1, 2, 3, 4, 8], below: 16 },
];

/** Units that only take an s, as parseIngredientLine knows them. Others stay as they were written. */
const TAKES_S = ['cup', 'can', 'clove', 'fillet', 'slice'];

const SPELLINGS = new Map<string, string>(
  Object.entries({
    cup: 'cup cups',
    tbsp: 'tbsp tbsps tbs tablespoon tablespoons',
    tsp: 'tsp tsps teaspoon teaspoons',
    kg: 'kg kgs kilogram kilograms',
    g: 'g gram grams',
    l: 'l liter liters litre litres',
    ml: 'ml mls milliliter milliliters millilitre millilitres',
    lb: 'lb lbs pound pounds',
    oz: 'oz ounce ounces',
  }).flatMap(([name, words]) => words.split(' ').map((word): [string, string] => [word, name]))
);

export interface ShoppingUnit {
  /** As it was written, trimmed. */
  text: string;
  /** What it is compared by when it is not a known unit. */
  key: string;
  known: KnownUnit | null;
}

/** Lower case, single spaces, and one way of writing accented letters. */
export function foldText(text: string): string {
  return text.normalize('NFC').trim().split(/\s+/).join(' ').toLowerCase();
}

/** True when `plural` is a simple plural of `singular`: onion(s), tomato(es), berry (berries). */
function isPluralOf(plural: string, singular: string): boolean {
  const lastWord = singular.slice(singular.lastIndexOf(' ') + 1);
  if (lastWord.length < 3 || !/\p{L}$/u.test(lastWord)) return false;
  if (plural === `${singular}s`) return !singular.endsWith('s');
  if (plural === `${singular}es`) return /(?:[osxz]|ch|sh)$/.test(singular);
  return plural === `${singular.slice(0, -1)}ies` && /[^aeiou]y$/.test(singular);
}

/** Whether two folded names are the same, or one is the simple plural of the other. */
export function sameName(a: string, b: string): boolean {
  return a === b || isPluralOf(a, b) || isPluralOf(b, a);
}

export function readUnit(text: string): ShoppingUnit {
  const trimmed = text.trim();
  const folded = foldText(trimmed).replace(/\.$/, '');
  // 'T' is a tablespoon to some and 't' a teaspoon, so a lone t is never folded or converted.
  const key = folded === 't' ? trimmed.charAt(0) : folded;
  const name = SPELLINGS.get(folded);
  return { text: trimmed, key, known: KNOWN_UNITS.find((unit) => unit.name === name) ?? null };
}

/** Whether amounts in the two units can be added up exactly. */
export function unitsAddUp(a: ShoppingUnit, b: ShoppingUnit): boolean {
  if (a.known && b.known) return a.known.system === b.known.system;
  if (a.known || b.known) return false;
  // 'cup + 2 tbsp' as a unit holds a second amount, which adding would not double.
  if (/[+&/]|\b(?:plus|and|or)\b/.test(a.key)) return false;
  return sameName(a.key, b.key);
}

const LARGEST_AMOUNT = 1_000_000;
const SMALLEST_AMOUNT = 0.01;

/** The value of an amount that is one plain number, else null: a range, words, nothing, zero. */
function plainAmount(text: string): number | null {
  const value = parseQuantity(asciiFractions(text));
  return value !== null && value >= SMALLEST_AMOUNT && value <= LARGEST_AMOUNT ? value : null;
}

export interface Reading {
  /** In the units' smallest unit; null when the amount is not certain. */
  total: number | null;
  units: ShoppingUnit[];
  /** Of an amount in two parts, what the second comes to: 3 of '1 lb 3 oz'. */
  rest?: number;
}

const MEASURES = /^(\d[\d./ ]{0,15}) ?([a-z]{1,11}\.?)(?: (?:\+ )?(\d[\d./ ]{0,15}) ?([a-z]{1,11}\.?))?$/i;

/** '1 cup + 1 tsp' and '1 lb 3 oz' as writeTotal writes them, or '2 cups' typed in their place. */
function readMeasures(text: string): Reading | null {
  const match = MEASURES.exec(asciiFractions(text));
  if (!match) return null;
  const [, amount, unit, restAmount, restUnit] = match;
  const first = readTotal(amount, unit);
  if (first.total === null || !first.units[0].known) return null;
  if (restAmount === undefined) return first;
  const rest = readTotal(restAmount, restUnit);
  // Only a smaller unit goes on with the amount before it.
  if (rest.total === null || !unitsAddUp(first.units[0], rest.units[0])) return null;
  if ((rest.units[0].known?.size ?? Infinity) >= first.units[0].known.size) return null;
  return { total: first.total + rest.total, units: [...first.units, ...rest.units], rest: rest.total };
}

/** What an amount and its unit come to. */
export function readTotal(amount: string, unitText: string): Reading {
  const unit = readUnit(unitText);
  const value = plainAmount(amount);
  if (value !== null) return { total: value * (unit.known?.size ?? 1), units: [unit] };
  return (unit.text ? null : readMeasures(amount)) ?? { total: null, units: [unit] };
}

/** How far the text is from the value, as a share of the value. */
function errorOf(text: string, value: number): number {
  const read = parseQuantity(text);
  return read === null ? Infinity : Math.abs(read - value) / value;
}

const EXACT = 1e-6;
const CLOSE = 0.005;

/** The value as text: the app's fractions when they are close enough, else decimals. */
export function amountText(value: number): string {
  const text = formatQuantity(value);
  if (errorOf(text, value) <= CLOSE) return text;
  return String(Number(value.toFixed(value < 0.1 ? 4 : 2)));
}

/** The unit as it goes with a number of it: '1 1/2 cans', '1/2 can', '2 tbsp'. */
export function unitText(count: number, unit: ShoppingUnit): string {
  const name = unit.known?.name ?? TAKES_S.find((word) => sameName(word, unit.key));
  if (!name) return unit.text;
  return count > 1 && TAKES_S.includes(name) ? `${name}s` : name;
}

interface Written {
  amount: string;
  unit: string;
}

function measure(count: number, unit: KnownUnit): Written {
  const amount = unit.system.startsWith('metric') ? String(count) : formatQuantity(count);
  return { amount, unit: unitText(count, readUnit(unit.name)) };
}

/** The amount of the unit that a cook recognises, no more than `slack` from the total, or null. */
function recognised(total: number, unit: KnownUnit, slack: number): number | null {
  const value = total / unit.size;
  for (const part of unit.parts) {
    const near = Math.round(value * part) / part;
    if (near > 0 && near >= (unit.from ?? 0) && Math.abs(near - value) * unit.size <= slack) return near;
  }
  return null;
}

function inOneUnit(total: number, choices: KnownUnit[], slack: number): Written | null {
  for (const unit of choices) {
    const count = recognised(total, unit, slack);
    if (count !== null && (unit === choices[0] || count < (unit.below ?? Infinity))) return measure(count, unit);
  }
  return null;
}

/** As much as fits of a larger unit, then the rest in a smaller one. */
function inTwoUnits(total: number, choices: KnownUnit[], slack: number): Written | null {
  for (const [at, unit] of choices.entries()) {
    const lead = Math.max(0, ...(unit.leads ?? []).map((part) => Math.floor((total / unit.size) * part) / part));
    if (lead === 0) continue;
    for (const smaller of choices.slice(at + 1)) {
      const rest = recognised(total - lead * unit.size, smaller, slack);
      if (rest === null) continue;
      const [first, second] = [measure(lead, unit), measure(rest, smaller)];
      const joint = unit.system === 'us-weight' ? ' ' : ' + ';
      // All in the amount: a unit field that holds an amount too would be easy to edit wrongly.
      return { amount: `${first.amount} ${first.unit}${joint}${second.amount} ${second.unit}`, unit: '' };
    }
  }
  return null;
}

/**
 * A total as a cook would measure or buy it (see KNOWN_UNITS), exactly when that is possible, else
 * within 0.5%, or about 1% for a small odd amount. Never in a larger unit than it was given in: two 14 oz cans are 28 oz.
 */
export function writeTotal(total: number, units: ShoppingUnit[]): Written {
  const used = units.flatMap((unit) => (unit.known ? [unit.known] : []));
  if (used.length === 0) {
    const byLength = [...units].sort((a, b) => a.key.length - b.key.length);
    return { amount: amountText(total), unit: unitText(total, byLength[total > 1 ? byLength.length - 1 : 0]) };
  }

  const largest = Math.max(...used.map((unit) => unit.size));
  const choices = KNOWN_UNITS.filter((unit) => unit.system === used[0].system && unit.size <= largest);
  for (const share of [EXACT, CLOSE]) {
    const written = inOneUnit(total, choices, total * share) ?? inTwoUnits(total, choices, total * share);
    if (written) return written;
  }
  // A small amount with odd decimals, such as 0.21 tsp.
  const smallest = choices[choices.length - 1];
  return { amount: amountText(total), unit: smallest.name };
}
