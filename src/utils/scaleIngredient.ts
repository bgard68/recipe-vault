import { formatQuantity, parseQuantity } from './format';

// Scales a recipe's ingredients to other servings. A wrong number is worse than none, so only what
// is certainly the row's amount is scaled, and the user is told about any other.

/** A scaled quantity as text. */
export interface WrittenMeasure {
  amount: string;
  unit: string;
  /** What goes before the amount when it is not the exact one. */
  remark: '' | 'about ' | 'less than ';
}

/** How a scaled quantity is written: exactly and in its own unit, or as a cook measures it (cookingAmounts.ts). */
export interface MeasureWriter {
  one: (value: number, unit: string) => WrittenMeasure;
  range: (low: number, high: number, separator: string, unit: string) => WrittenMeasure;
}

const exactly: MeasureWriter = {
  one: (value, unit) => ({ amount: formatQuantity(value), unit, remark: '' }),
  range(low, high, separator, unit) {
    const from = formatQuantity(low);
    const to = formatQuantity(high);
    return { amount: from === to ? from : `${from}${separator}${to}`, unit, remark: '' };
  },
};

/**
 * Scales an ingredient's quantity (supports integers, decimals, simple fractions like "1/2",
 * mixed fractions like "1 1/2", and ranges like "2-3"). Any other text stays as it is.
 */
export function scaleAmount(rawAmount: string, factor: number): string {
  const trimmed = rawAmount.trim();
  if (!trimmed || factor === 1) return trimmed;
  return scaledQuantity(trimmed, '', factor, exactly)?.amount ?? trimmed;
}

/** The scaled amount or range, or null when it is not a quantity that can be read or shown. */
export function scaledQuantity(amount: string, unit: string, factor: number, write: MeasureWriter): WrittenMeasure | null {
  const value = parseQuantity(amount);
  if (value === null) return scaledRange(amount, unit, factor, write);
  return Number.isFinite(value * factor) ? write.one(value * factor, unit) : null;
}

/** '2-3', '1 to 2' or '1 or 2' with both ends scaled, or null when it is not certainly a range. */
function scaledRange(amount: string, unit: string, factor: number, write: MeasureWriter): WrittenMeasure | null {
  const parts = /^(\d[\d./ ]{0,20}?)( ?[-\u2013\u2014] ?| (?:to|or) )(\d[\d./ ]{0,20})$/i.exec(amount);
  if (!parts) return null;
  const [, first, separator, second] = parts;
  const low = parseQuantity(first);
  const high = parseQuantity(second);
  if (low === null || high === null || low <= 0) return null;
  // '1-1/2' would run backwards as a range: it is how some write 1 1/2, as the paste reader knows.
  if (high < 1 && separator === '-' && /^\d+$/.test(first)) return scaledQuantity(`${first} ${second}`, unit, factor, write);
  // Ends this far apart are two numbers, not a range: '1 - 14 oz can' (as in pastedAmount.ts).
  if (high <= low || high > low * 4) return null;
  return write.range(low * factor, high * factor, separator, unit);
}

/** Units of volume in ml and of weight in g, to tell whether two measures are the same amount. */
const MEASURES = new Map(
  (
    [
      ['volume', 1, 'ml mls milliliter milliliters millilitre millilitres'],
      ['volume', 1000, 'l liter liters litre litres'],
      ['volume', 4.93, 'tsp tsps teaspoon teaspoons'],
      ['volume', 14.79, 'tbsp tbsps tbs tablespoon tablespoons'],
      ['volume', 236.6, 'cup cups'],
      ['volume', 29.57, 'floz'],
      ['weight', 1, 'g gr gram grams gramme grammes'],
      ['weight', 1000, 'kg kgs kilogram kilograms'],
      ['weight', 28.35, 'oz ounce ounces'],
      ['weight', 453.6, 'lb lbs pound pounds'],
    ] as const
  ).flatMap(([kind, size, names]) => names.split(' ').map((name) => [name, { kind, size }] as const))
);
const FLUID_OUNCE_PER_OUNCE = 29.57 / 28.35;

const measureOf = (unit: string) => MEASURES.get(unit.toLowerCase().replace(/[. ]/g, ''));
/** Cups differ by country and pages round, so two measures of one amount are rarely equal. */
const agree = (a: number, b: number) => Math.abs(a - b) <= 0.08 * Math.max(a, b);
/** Grams per ml that no ingredient reaches; honey has 1.4. */
const TOO_DENSE = 1.6;

/** True when '(240 ml)' after '1 cup' can only be the same amount again, and not one of each cup. */
function isSameAmount(value: number, unit: string, second: number, secondUnit: string, between: string): boolean {
  const a = measureOf(unit);
  const b = measureOf(secondUnit);
  if (!a || !b || value <= 0 || second <= 0) return false;
  const first = value * a.size;
  const other = second * b.size;
  if (a.kind === b.kind) return agree(first, other);

  // An 'oz' beside a volume is often a fluid ounce.
  const ounces = MEASURES.get('oz');
  if (a === ounces || b === ounces) {
    if (agree(first * (a === ounces ? FLUID_OUNCE_PER_OUNCE : 1), other * (b === ounces ? FLUID_OUNCE_PER_OUNCE : 1))) return true;
  }
  // Weight against volume says nothing by itself. '1 cup rice and beans (100 g)' may weigh the beans.
  if (between.length > 100 || !/^[\p{L} '-]*$/u.test(between) || /\b(?:and|with|plus|or|in|of|from)\b/i.test(between)) return false;
  const density = a.kind === 'weight' ? first / other : other / first;
  if (density > TOO_DENSE) return false;
  // '2 cups (240 g)' may mean 240 g each, unless one cup could not weigh that much.
  return value <= 1 || !Number.isInteger(value) || (b.kind === 'weight' && density * value > TOO_DENSE);
}

/** A measure alone in brackets: '(240 ml)', '(about 1 1/2 cups)'. Every repeat is bounded, so it stays linear. */
const BRACKETED_MEASURE =
  /\((about |approx\.? |approximately |~ ?)?(\d{1,4} \d{1,2}\/\d{1,2}|\d{1,3}\/\d{1,2}|\d{1,6}(?:\.\d{1,2})?)( ?)([a-z]{1,12}(?:\.? oz)?\.?)\)/gi;

/** Numbers that are not amounts: '2% milk', '12-inch tortilla'. */
const NOT_AN_AMOUNT =
  /(?<!\d)(?:\d{1,6}(?:\.\d{1,3})? ?%|(?:(?:\d{1,3}[ -])?\d{1,2}\/\d{1,2}|\d{1,4}(?:\.\d{1,3})?)[- ]?(?:inch(?:es)?\b|cm\b|mm\b|"))/gi;
/** The same beside a scaled amount: '80/20 beef', '00 flour'. */
const KIND_NUMBER = /(?<!\d)(?:\d{2}\/\d{2}|00)(?!\d)/g;
/** A package's size, which stays right when the packages are counted: '(14 oz) can', '400g tins'. */
const SIZE = String.raw`\d{1,5}(?:\.\d{1,2})?[- ]?(?:fl\.? )?(?:oz|ounces?|g|grams?|kg|ml|l|lbs?|pounds?)\.?`;
const PACKAGE = '(?:tin|can|jar|pack|packet|package|bag|box|bottle|carton|block|sachet|envelope|container|tub)(?:s|es)?';
const PACKAGE_SIZE = new RegExp(String.raw`(?<!\d)\(?${SIZE}\)?[- ]${PACKAGE}\b`, 'gi');
/** The same at the start of the unit field, where the package may be named in the item. */
const PACKAGE_UNIT = new RegExp(`^(?:x |small |medium |large )?${PACKAGE_SIZE.source}`, 'i');
/** The same after the package, in the unit field: 'can (10.5 oz)'. */
const SIZE_AFTER_PACKAGE = new RegExp(String.raw`^((?:small |medium |large )?${PACKAGE}) ?\(${SIZE}\)`, 'i');
/** The size of one piece, which stays right when the pieces are counted: '(6 oz each)'. */
const SIZE_OF_EACH = new RegExp(String.raw`\((?:about )?${SIZE} each\)`, 'gi');
const PERCENT = /(?<!\d)\d{1,6}(?:\.\d{1,3})? ?%/g;

const COUNT =
  '(?:half|quarter|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|' +
  'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|dozens?|couple|several|few)';
// Not 'l' and 'g': "a l'orange" names no amount.
const UNIT_WORDS = [...MEASURES.keys()].filter((name) => name.length > 1).join('|');
/** An amount in words: 'half a lemon', 'an onion', 'juice of a lemon'. '2% milk, a splash' has none. */
const WORDED_AMOUNT = new RegExp(`\\b${COUNT}\\b|(?:^|\\b(?:of|from|and|plus|or|with) )an? `, 'i');
/** An amount without a number: 'tin of tomatoes', 'pair of duck breasts'. Any word may stand before 'of', save in names. */
const AMOUNT_OF = /(?<!\b(?:cream|instead|bicarb|bicarbonate|vinegar)) of (?!(?:(?:your |any )?(?:choice|kind|type)|palm)\b)/i;
/** The same without 'of': 'bunch coriander', 'large handful spinach'. */
const MEASURE_FIRST = new RegExp(
  '^(?:(?:small|medium|large|big|good|generous|heaped|level|scant) ){0,2}' +
    '(?:bunch|handful|pinch|dash|splash|drizzle|glug|knob|clove(?! oil)|sprig|slice|piece|head(?! ?cheese)|stick|stalk|sheet|rasher|fillet|loaf|loaves|' +
    'tin|can|jar|bag|pack|packet|package|pkg|tub|box|bottle|carton|block|sachet|container|punnet|pair|' +
    'cup|tbsp|tablespoon|tsp|teaspoon|pint|quart|litre|liter|kilo|ounce|pound(?! cake))(?:e?s)? \\p{L}',
  'iu'
);
/** What the unit field may say when there is no amount: 'to taste', 'as needed', 'for frying'. */
const NOT_A_UNIT = /^(?:to|as|for|optional)\b/i;
/** One beside a scaled amount: 'plus two tablespoons', '(two sticks)', 'or a cup'. 'Cut in half' is none. */
const OTHER_WORDED_AMOUNT = new RegExp(
  `(?:\\b(?:plus|and|or|with|from|of|about) |\\()${COUNT}\\b|(?:\\b(?:plus|and) |[+&] ?)an? |\\b(?:${COUNT}(?: an?)?|an?) (?:${UNIT_WORDS})\\b`,
  'i'
);
/**
 * An item that goes on with its row's number. The quick-paste list used to save '2-3 cloves' as
 * '2' and '-3 cloves', and '2% milk' as '2' and '% milk'.
 */
export const REST_OF_NUMBER = /^(?:[-\u2013\u2014/\u2044.,%"]|(?:to|or|and|&|\+) ?\d|and (?:a|one) half\b|\p{No})/iu;

/**
 * '1/2 cups flour' after '1' is one and a half cups. Not a size ('1/2-inch pieces') or a kind
 * ('80/20 beef'). '4' of '1/4 lb burgers' looks the same, so such a row is left alone too.
 */
const REST_OF_MIXED_NUMBER = /^\d ?[/\u2044] ?\d{1,2}(?![\d/])(?![- ]?(?:inch(?:es)?\b|cm\b|mm\b|"))/i;

const hasNumber = (text: string) => /[\d\p{No}]/u.test(text);

/** True when a row without an amount that can be scaled names one in its text. */
function namesAmount(amount: string, unit: string, item: string): boolean {
  const text = [amount, unit, item.trim()].filter(Boolean).join(' ');
  if (hasNumber(text.replace(PERCENT, '')) || WORDED_AMOUNT.test(text)) return true;
  // 'bunch' alone in the unit field is one bunch, whatever the word.
  if (!amount && unit && !NOT_A_UNIT.test(unit)) return true;
  return AMOUNT_OF.test(text) || MEASURE_FIRST.test(text);
}

/** The unit field without a size that stays right when the packages or pieces are counted. */
function unitWithoutSize(unit: string, item: string): string {
  // After an amount, '1/2-inch piece' may be the rest of '1 1/2-inch'.
  if (/^(?:\d{1,6}[/\u2044]|\p{No})/u.test(unit)) return unit;
  const size = PACKAGE_UNIT.exec(`${unit} ${item}`);
  return unit
    .slice(size ? size[0].length : 0)
    .replace(SIZE_AFTER_PACKAGE, '$1')
    .replace(NOT_AN_AMOUNT, '')
    .trimStart();
}

/** True when the amount is only the start of a number that goes on in the unit or, without one, in the item. */
function isSplit(unit: string, unitRest: string, item: string): boolean {
  if (!unit) return REST_OF_NUMBER.test(item.trimStart()) || REST_OF_MIXED_NUMBER.test(item.trimStart());
  // The whole unit too: in 'to 2-inch piece' the size taken out is the rest of the number.
  return REST_OF_NUMBER.test(unit) || REST_OF_NUMBER.test(unitRest) || /^[\d\p{No}]/u.test(unitRest);
}

export interface ScaledIngredient {
  amount: string;
  item: string;
  /** True when a quantity in the row still is the one for the recipe's own servings. */
  unscaled: boolean;
}

/**
 * An ingredient for `factor` times the servings. A second measure of the same amount, such as
 * '(240 ml)' after '1 cup', is scaled with it, but only when it is certain to be one. Any other
 * quantity keeps its text and sets `unscaled`, so that the user can be told.
 */
export function scaleIngredient(
  ingredient: { amount: string; unit: string; item: string },
  factor: number
): ScaledIngredient {
  const { amount, item, unscaled } = scaleIngredientWith(ingredient, factor, exactly);
  return { amount, item, unscaled };
}

/** The same with the amounts written by `write`, which may put them in another unit. */
export function scaleIngredientWith(
  ingredient: { amount: string; unit: string; item: string },
  factor: number,
  write: MeasureWriter
): ScaledIngredient & { unit: string } {
  const { item } = ingredient;
  const amount = ingredient.amount.trim();
  const unit = ingredient.unit.trim();
  if (factor === 1) return { amount, unit, item, unscaled: false };

  const unitRest = unitWithoutSize(unit, item);
  if (amount && isSplit(unit, unitRest, item)) return { amount, unit, item, unscaled: true };

  const value = parseQuantity(amount);
  const scaled = scaledQuantity(amount, unit, factor, write);
  if (scaled === null) return { amount, unit, item, unscaled: namesAmount(amount, unit, item) };

  let unread = '';
  let position = 0;
  const scaledItem = item.replace(
    BRACKETED_MEASURE,
    (whole, about: string | undefined, quantity: string, space: string, secondUnit: string, at: number) => {
      const second = parseQuantity(quantity);
      const shown = scaledQuantity(quantity, secondUnit, factor, write);
      // A range (no single value) may not match its second measure at both ends: that one stays.
      if (value === null || second === null || shown === null || !isSameAmount(value, unit, second, secondUnit, item.slice(0, at))) return whole;
      unread += `${item.slice(position, at)} `;
      position = at + whole.length;
      const remark = shown.remark === 'less than ' ? shown.remark : (about ?? shown.remark);
      return `(${remark}${[shown.amount, shown.unit].filter(Boolean).join(space)})`;
    }
  );
  unread = (unread + item.slice(position)).replace(KIND_NUMBER, '');
  // The dairy product, not an amount.
  unread = unread.replace(/\bhalf and half\b/gi, '');
  unread = unread.replace(SIZE_OF_EACH, '');
  if (!unit) unread = unread.replace(PACKAGE_SIZE, '');
  // The unit is not scaled either: 'cup plus 2 tbsp', 'cup (120 g)'.
  const unscaled = [unread.replace(NOT_AN_AMOUNT, ''), unitRest].some((text) => hasNumber(text) || OTHER_WORDED_AMOUNT.test(text));
  return { amount: `${scaled.remark}${scaled.amount}`, unit: scaled.unit, item: scaledItem, unscaled };
}
