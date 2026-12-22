import { asciiFractions, readAmount } from './pastedAmount';

// Reads the times and servings in pasted recipes. Input is cleaned text (pastedText.ts). Only what
// is certain is read: the form shows a time or yield that is missing, but not one that is wrong.

const MINUTES_PER_UNIT = new Map(
  Object.entries({
    1440: 'd day days',
    60: 'h hr hrs hour hours',
    1: 'm min mins minute minutes',
    [1 / 60]: 's sec secs second seconds',
  }).flatMap(([minutes, names]) => names.split(' ').map((name): [string, number] => [name, Number(minutes)]))
);

/**
 * ISO 8601: P1W, PT1H30M, P0Y0M0DT0H35M0.000S. A decimal comma is allowed there, as is a point.
 * Years and months only as zeros: they have no fixed length, and no recipe takes that long.
 */
const ISO_DURATION =
  /^P(?:0{1,4}Y)?(?:0{1,4}M)?(?:(\d{1,6}(?:[.,]\d{1,6})?)W)?(?:(\d{1,6}(?:[.,]\d{1,6})?)D)?(?:T(?:(\d{1,6}(?:[.,]\d{1,6})?)H)?(?:(\d{1,6}(?:[.,]\d{1,6})?)M)?(?:(\d{1,6}(?:[.,]\d{1,6})?)S)?)?$/i;

function isoMinutes(text: string): number | null {
  const iso = ISO_DURATION.exec(text);
  if (!iso || iso.slice(1).every((part) => part === undefined)) return null;
  const [weeks, days, hours, minutes, seconds] = iso.slice(1).map((part) => Number((part ?? '0').replace(',', '.')));
  return (weeks * 7 + days) * 1440 + hours * 60 + minutes + seconds / 60;
}

/** '1:30:00' or '1:30 hours'. '1:30' alone may be minutes and seconds, so it is not read. */
function clockMinutes(text: string): number | null {
  const clock = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d)| ?(?:h|hrs?|hours?))$/i.exec(text);
  return clock && Number(clock[1]) * 60 + Number(clock[2]) + Number(clock[3] ?? 0) / 60;
}

/** Amounts with units, largest unit first: '1 hour & 20 minutes', '1h30', or a bare '20'. */
function wordMinutes(text: string): number | null {
  let total = 0;
  let position = 0;
  let previous = Infinity;
  while (position < text.length) {
    const amount = readAmount(text, position);
    if (!amount) return null;
    const word = /^ ?([a-z]+)\.?/i.exec(text.slice(amount.end));
    position = amount.end + (word ? word[0].length : 0);
    // A whole number without a unit is minutes, alone or as the end of '1 hr 30'. '1 1/2' may be hours.
    const unit = word ? MINUTES_PER_UNIT.get(word[1].toLowerCase()) : 1;
    if (!unit || unit >= previous) return null;
    if (!word && (position < text.length || (previous !== 60 && total > 0) || !/^\d+$/.test(amount.text))) return null;
    // '1.30 hours' is written for both 1.3 hours and 1:30.
    if (unit === 60 && /^\d+\.(?!25|50|75)\d\d$/.test(amount.text)) return null;
    total += amount.value * unit;
    previous = unit;
    position += /^,? ?(?:(?:and|plus|&|\+) ?)?/i.exec(text.slice(position))![0].length;
  }
  return total;
}

/** Whole minutes in an ISO 8601 duration, a clock time or words, or null when not certain. */
export function parseMinutes(raw: string): number | null {
  if (raw.length > 100) return null;
  const text = asciiFractions(raw)
    .replace(/^(?:about|approx\.?|approximately|around|~) ?/i, '')
    .replace(/^half an hour$/i, '30 minutes')
    .replace(/^an hour$/i, '1 hour');
  if (!text) return null;
  const minutes = isoMinutes(raw) ?? clockMinutes(text) ?? wordMinutes(text);
  return minutes === null ? null : Math.round(minutes);
}

// No lookbehind: a browser without it would fail to load the whole app.
const NUMBER = String.raw`(\d{1,6})(?![\d/]|[.,:]\d)`;
const START = String.raw`(?:^|[^\d./,:-])`;
const RANGE_END = String.raw`(?: ?(?:[-\u2013\u2014]|to|or) ?\d{1,6}(?![\d/]|[.,]\d))?`;
/** The number beside a word for servings: 'serves 10', 'servings: 4', '4-6 portions'. */
const SERVINGS_BEFORE = new RegExp(String.raw`\b(?:serves|servings|feeds|portions):? (?:about |approx\.? |around |up to )?${NUMBER}`, 'i');
const SERVINGS_AFTER = new RegExp(`${START}${NUMBER}${RANGE_END} (?:servings?(?! size)|portions?|people|persons?|guests)\\b`, 'i');
/** Any other number, with a range's end, 'dozen', and the word it counts. */
const COUNT = new RegExp(String.raw`${START}${NUMBER}${RANGE_END}( dozen)?(?:(-| ?)([a-z"\u2033\u00D7%\u00B0]+))?`, 'gi');

/** Words after a number that make it a size, an amount, a time, or one whole thing to be shared. */
const NOT_SERVINGS = new Set(
  (
    'x \u00D7 " \u2033 % \u00B0 in inch inches cm mm c cup cups tbsp tablespoon tablespoons tsp teaspoon teaspoons oz ounce ounces ' +
    'lb lbs pound pounds g gram grams kg kilogram kilograms ml millilitres milliliters cl dl l litre litres liter liters ' +
    'pint pints quart quarts gallon gallons min mins minute minutes hour hours loaf loaves cake cakes cheesecake pie pies ' +
    'kcal cal cals calorie calories kj tart tarts quiche pizza pizzas batch batches pan pans tray trays jar jars dish dishes bottle bottles crust crusts recipe'
  ).split(' ')
);

/** The number stated to be servings, a range's lower end, or null. */
function statedServings(text: string): number | null {
  const match = SERVINGS_BEFORE.exec(text) ?? SERVINGS_AFTER.exec(text);
  return match && Number(match[1]);
}

/** The one number in the text that can be a count of servings, such as '24 cookies', or null. */
function countedServings(text: string): number | null {
  const outside = text.replace(/ ?\([^()]*\)/g, '');
  // '1,000', '1 1/2' and '1.5' are never a number of servings, nor is what stands beside them.
  if (/\d[.,/:]\d/.test(outside) || /serving size|per serving/i.test(outside)) return null;
  const counts = [...outside.matchAll(COUNT)].filter((match) => {
    const [whole, , dozen, hyphen, word] = match;
    // In '1 9-inch pie' and '3 8-ounce jars' the first number counts the pies and jars.
    if (!dozen && !word && /^ ?\d/.test(outside.slice(match.index + whole.length))) return false;
    return !(hyphen === '-' && word) && !NOT_SERVINGS.has((word ?? '').toLowerCase());
  });
  if (counts.length !== 1) return null;
  const [, number, dozen, , word] = counts[0];
  // One of something, such as '1 large flatbread', is a whole to be shared.
  return Number(number) === 1 && word && !dozen ? null : Number(number) * (dozen ? 12 : 1);
}

/** The servings in one or more ways of stating the yield, or null when none is certain. */
export function parseServings(yields: string[]): number | null {
  const given = yields.slice(0, 20).map((text) => asciiFractions(text.slice(0, 200)));
  // Sites give '6' and '6 cups' side by side; the longer one says what the number counts.
  const texts = given.filter((text) => !/^\d+$/.test(text) || !given.some((other) => other.startsWith(`${text} `)));
  for (const read of [statedServings, countedServings]) {
    for (const text of texts) {
      const servings = read(text);
      if (servings) return servings;
    }
  }
  return null;
}
