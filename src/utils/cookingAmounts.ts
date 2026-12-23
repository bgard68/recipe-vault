// A recipe's ingredients at other servings, in amounts a cook can measure: 1/2 cup for 16 servings is
// 2 1/2 tbsp for 5, not 0.156 cup. Only for showing: scaleIngredient has the exact amounts, which the
// shopping list stores and adds up.
import { formatQuantity } from './format';
import { scaleIngredientWith, type MeasureWriter, type ScaledIngredient } from './scaleIngredient';
import { readUnit, unitText, writeTotal } from './shoppingUnits';

interface Marks {
  /** What is measured of the unit, simplest first: 1 is whole ones, 4 quarters, 10 tenths. */
  parts: (value: number) => number[];
  /** The least that can be measured. */
  least: number;
}

/** Anything counted, and units that are not known: 'eggs', 'cloves', 'packed cups'. */
const COUNTED: Marks = { parts: () => [1, 2, 3, 4], least: 1 / 8 };
const WITH_EIGHTHS: Marks = { parts: (value) => (value < 1 ? [1, 2, 3, 4, 8] : [1, 2, 3, 4]), least: 1 / 8 };
const LARGE_METRIC: Marks = { parts: (value) => (value < 1 ? [1, 2, 4] : [1, 2, 4, 10, 100]), least: 1 / 4 };

const MARKS: Record<string, Marks> = {
  cup: { parts: () => [1, 2, 3, 4], least: 1 / 4 },
  tbsp: { parts: () => [1, 2], least: 1 / 2 },
  tsp: WITH_EIGHTHS,
  lb: { parts: () => [1, 2, 3, 4], least: 1 / 4 },
  oz: WITH_EIGHTHS,
  kg: LARGE_METRIC,
  l: LARGE_METRIC,
  g: { parts: (value) => (value < 10 ? [1, 2, 10] : [1]), least: 1 / 10 },
  ml: { parts: (value) => (value < 10 ? [1, 2] : [1]), least: 1 / 2 },
};

/** The unit that takes what the larger ones of its system cannot measure. */
const SMALLEST: Record<string, string> = {
  'us-volume': 'tsp',
  'us-weight': 'oz',
  'metric-weight': 'g',
  'metric-volume': 'ml',
};

const EXACT = 1e-6;
/** Up to 2% off, as formatQuantity: nobody measures that closely. */
const SAME = 0.02;
/** Further off it is said to be 'about' the amount, which 1/4 cup is for 0.234 cup. */
const NEAR = 0.07;
/** Beyond this, fractions mean nothing, and the sums below could overflow. */
const LARGEST = 1_000_000;

const TBSP_IN_TSP = 3;
/** From here on, cups. */
const TBSP_BELOW = 8;

/** '1 tbsp + 2 tsp' and '5 tbsp', but not '3 tbsp + 2 1/4 tsp', which is too much work. */
const ENDS_WHOLE = /(?:^| )\d+ [a-z]+$/;

type Unit = ReturnType<typeof readUnit>;
type Remark = '' | 'about ' | 'less than ';

interface Shown {
  amount: string;
  unit: string;
  remark: Remark;
  /** True for '1 tbsp + 2 tsp', which holds its units itself. */
  twoParts: boolean;
}

const marksOf = (unit: Unit): Marks => (unit.known && MARKS[unit.known.name]) ?? COUNTED;

/** The simplest amount that can be measured and is no further off than `slack`, or null. */
function markWithin(value: number, marks: Marks, slack: number): number | null {
  for (const part of marks.parts(value)) {
    const mark = Math.round(value * part) / part;
    if (mark > 0 && Math.abs(mark - value) <= value * slack) return mark;
  }
  return null;
}

/** The nearest amount that can be measured, however far off; never zero. */
function nearestMark(value: number, marks: Marks): number {
  let nearest = marks.least;
  for (const part of marks.parts(value)) {
    const mark = Math.round(value * part) / part;
    if (mark > 0 && Math.abs(mark - value) < Math.abs(nearest - value) - EXACT) nearest = mark;
  }
  return nearest;
}

/** Halves, thirds, quarters and eighths as fractions; tenths of a gram or a kilogram as decimals. */
function markText(mark: number): string {
  const isFraction = [3, 8].some((part) => Math.abs(Math.round(mark * part) - mark * part) < EXACT);
  return isFraction ? formatQuantity(mark) : String(Number(mark.toFixed(2)));
}

/** The value in this unit and no other, with a remark when what is shown is noticeably off. */
function inUnit(value: number, unit: Unit): Shown {
  const marks = marksOf(unit);
  const mark =
    markWithin(value, marks, EXACT) ??
    markWithin(value, marks, SAME) ??
    markWithin(value, marks, NEAR) ??
    nearestMark(value, marks);
  let remark: Remark = '';
  if (value < marks.least * 0.75) remark = 'less than ';
  else if (Math.abs(mark - value) > value * SAME) remark = 'about ';
  return { amount: markText(mark), unit: unit.text, remark, twoParts: false };
}

/** The value in a known unit's smaller one, named as it goes with the amount. */
function inSmaller(total: number, smaller: Unit): Shown {
  const shown = inUnit(total / (smaller.known?.size ?? 1), smaller);
  return { ...shown, unit: unitText(total, smaller) };
}

/** The value as a cook would measure it: in its own unit when that is near enough, else in smaller ones. */
function measured(value: number, unit: Unit): Shown {
  const own = inUnit(value, unit);
  const { known } = unit;
  if (!own.remark || !known || SMALLEST[known.system] === known.name) return own;

  const total = value * known.size;
  const smaller = readUnit(SMALLEST[known.system]);
  const fits = total < (smaller.known?.below ?? Infinity);
  if (fits) {
    const shown = inSmaller(total, smaller);
    if (!shown.remark) return shown;
  }
  if (known.system.startsWith('metric')) return inSmaller(total, smaller);

  const written = writeTotal(total, [unit]);
  const split: Shown = { ...written, remark: '', twoParts: !written.unit };
  const inSpoons = written.unit !== '' && written.unit !== smaller.text;
  if (inSpoons || (split.twoParts && ENDS_WHOLE.test(written.amount))) return split;
  if (markWithin(value, marksOf(unit), NEAR) !== null) return own;
  // 7/16 cup is 7 tbsp, near enough, and not '1/3 cup + 5 1/4 tsp'.
  const spoons = total / TBSP_IN_TSP;
  if (known.name === 'cup' && spoons < TBSP_BELOW && markWithin(spoons, MARKS.tbsp, NEAR) !== null) {
    return inUnit(spoons, readUnit('tbsp'));
  }
  return split.twoParts ? split : inSmaller(total, smaller);
}

/**
 * Both ends of a range in one unit, as '5-10 tbsp': the one the lower end is measured in. A lower
 * end in two parts stays in the range's own unit, or is in the smallest when that is too large.
 * From a pound up the higher end is not put in ounces: '13 1/3 oz-1 2/3 lbs', each with its unit.
 */
function measuredRange(low: number, high: number, unit: Unit): [Shown, Shown] {
  const ends: [Shown, Shown] = [measured(low, unit), measured(high, unit)];
  const [from, to] = ends;
  if (!unit.known || (from.unit === to.unit && !from.twoParts && !to.twoParts)) return ends;
  if (unit.known.name === 'lb' && from.unit === 'oz' && high >= 1) {
    return [{ ...from, amount: `${from.amount} ${from.unit}` }, to];
  }
  let shared = readUnit(from.unit);
  if (from.twoParts) shared = low < marksOf(unit).least ? readUnit(SMALLEST[unit.known.system]) : unit;
  const size = unit.known.size / (shared.known?.size ?? 1);
  const name = shared.text === unit.text ? unit.text : unitText(high * size, shared);
  return [{ ...inUnit(low * size, shared), unit: name }, { ...inUnit(high * size, shared), unit: name }];
}

const forCooking: MeasureWriter = {
  one(value, unitName) {
    if (value <= 0 || value > LARGEST) return { amount: formatQuantity(value), unit: unitName, remark: '' };
    return measured(value, readUnit(unitName));
  },
  range(low, high, separator, unitName) {
    if (high > LARGEST) return { amount: `${formatQuantity(low)}${separator}${formatQuantity(high)}`, unit: unitName, remark: '' };
    const [from, to] = measuredRange(low, high, readUnit(unitName));
    if (from.amount === to.amount) return { amount: to.amount, unit: to.unit, remark: to.remark || from.remark };
    return { amount: `${from.amount}${separator}${to.amount}`, unit: to.unit, remark: from.remark || to.remark ? 'about ' : '' };
  },
};

/** An ingredient for `factor` times the servings, as the cook reads it; its unit may be another one. */
export function ingredientForCooking(
  ingredient: { amount: string; unit: string; item: string },
  factor: number
): ScaledIngredient & { unit: string } {
  return scaleIngredientWith(ingredient, factor, forCooking);
}
