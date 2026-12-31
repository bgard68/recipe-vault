import { asciiFractions, readAmount } from './pastedAmount';
import { readHeading } from './pastedHeadings';
import { isIngredientGroup } from './pastedParts';
import { endsOpen, endsSentence, isBulleted, isFull, isNumbered, joinLines, splitSentences, type Wrapping } from './pastedSentences';
import { COOKING_WORDS, STEP_WORDS, startsLikeStep } from './pastedStepWords';
import { withoutBullet } from './pastedText';

// Finds the list of ingredients in text that has no heading for it, by the amounts its lines
// begin with.

const MAX_INGREDIENT = 200;
/**
 * Lines without an amount ('Salt and pepper', 'For the sauce:') that may stand between two with one.
 * Without a limit, findRun could read the whole text again from each amount.
 */
const MAX_GAP = 8;

const MEASURE =
  /^ ?(?:tbsps?|tbs|tablespoons?|tsps?|teaspoons?|cups?|c|t|fl\.? oz|oz|ounces?|lbs?|pounds?|g|gr|grams?|grammes?|kgs?|kilos?|kilograms?|mls?|millilit(?:er|re)s?|cl|dl|l|lit(?:er|re)s?|quarts?|qts?|pints?|cloves?|cans?|tins?|jars?|sticks?|bunch(?:es)?|pinch(?:es)?|dash(?:es)?|slices?|sprigs?|heads?|stalks?|packages?|packets?|packs?|pkgs?|bags?|boxes|box|handfuls?|scoops?)(?:\.|(?![\p{L}\p{N}'\u2019-]))/iu;
/** '1 (14 oz) can', '2 x 400 g tins', '1 - 8 oz block' */
const PACKED = /^ (?:[-\u2013x\u00D7] ?)?\(?\d{1,4}(?:\.\d{1,2})?[- ]?(?:oz|ounces?|g|grams?|kg|lbs?|pounds?|ml|l|inch|in|cm)\b/i;
/** What a number counts or measures when it is not an ingredient. */
const NOT_FOOD =
  /^[ -]?(?:\u00B0|%|(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|h|days?|nights?|weeks?|months?|years?|am|pm|degrees?|deg|f|people|persons?|adults?|child|children|kids|servings?|portions?|likes?|comments?|shares?|views?|followers?|reactions?|stars?|reviews?|ratings?|votes?|ingredients?|steps?|recipes?|reasons?|ways?|things?|tips?|times?|sets?|reps?|laps?|percent|kcal|calories|cals?|kj|km|miles?|points?|goals?|more|other|others|of|or|and|new|easy|simple|best|(?:g|mg|mcg) (?:of )?(?:fat|saturates|carbs?|carbohydrates?|protein|fib(?:re|er)|sodium|cholesterol))(?![\p{L}\p{N}]))/iu;
const REPORTED = /\b(?:was|were|has|had|said)\b/i;
const PROSE = /\b(?:is|are|will|that|this|you|we|they|it|i)\b/i;

/** The line without its bullet or its number in a list. */
export const itemText = (line: string) => withoutBullet(line).replace(/^\d{1,3}[.)] /, '');

/** 'measured' for '2 cups flour', 'counted' for '2 eggs', else null. */
export function amountKind(line: string): 'measured' | 'counted' | null {
  if (line.length > MAX_INGREDIENT) return null;
  const text = asciiFractions(itemText(line));
  if (!/^\d/.test(text)) return null;
  const amount = readAmount(text, 0);
  if (amount?.value === 0 || REPORTED.test(text)) return null;
  // Where readAmount cannot tell what a number means ('1 - 14 oz can'), the first digits will do.
  const rest = text.slice(amount?.end ?? /^\d+/.exec(text)![0].length);
  if (NOT_FOOD.test(rest) || (/^ ?c\b/i.test(rest) && (amount?.value ?? 0) >= 50)) return null;
  if (MEASURE.test(rest) || PACKED.test(rest)) return 'measured';
  const name = rest.slice(1);
  const isCounted =
    amount !== null && amount.value < 1000 && /^ [\p{L}(]/u.test(rest) && text.length <= 80 &&
    !endsSentence(text) && splitSentences(text, 2).length === 1 && !PROSE.test(name);
  // '1 Melt the butter' is a step whose number has no full stop.
  return isCounted && !(/^\p{Lu}/u.test(name) && startsLikeStep(name)) ? 'counted' : null;
}

/** '7 Layer Dip' as the very first line is the title. */
const isNumberTitle = (line: string) => !isBulleted(line) && /^\d+(?: (?:\p{Lu}[\p{L}'\u2019-]*|and|&|with|the|of)){2,8}!?$/u.test(line);

/** A next line that can only go on with an ingredient. */
const GOES_ON =
  /^(?:\(|(?:and|or|plus|into|softened|melted|drained|divided|beaten|optional|chopped|diced|minced|cubed)\b|to (?:taste|serve|thin|garnish|coat|finish)\b|for (?:serving|garnish|frying|greasing|dusting|topping|drizzling)\b|if (?:needed|desired|using|you)\b|cut (?:in|into|up)\b|in (?:half|their|its|juice|oil|water|brine)\b|at room\b)/;
const ADVERB_END = / (?:finely|freshly|thinly|thickly|roughly|coarsely|lightly|very|well)$/i;

/** True when the next line is the rest of this ingredient, broken off by a narrow screen. */
function goesOnInNext(line: string, next: string, wrapping: Wrapping): boolean {
  if (isBulleted(next) || isNumbered(next) || isIngredientGroup(next) || readHeading(next)) return false;
  if (endsOpen(line)) return true;
  if (!/^[\p{Ll}(]/u.test(next) || line.endsWith(':')) return false;
  if (line.endsWith(',') || ADVERB_END.test(line.slice(-12)) || GOES_ON.test(next)) return true;
  return !STEP_WORDS.test(next) && (isBulleted(line) || isFull(line, next, wrapping));
}

/** Ingredients without an amount that can end the list. */
const NO_AMOUNT =
  /^(?:(?:an? )?(?:pinch|dash|splash|handful|drizzle|squeeze|few)\b|(?:[\p{L}-]{1,12} ){0,2}(?:salt|pepper)(?: (?:and|&) |$))|\b(?:to taste|optional|as needed|for (?:garnish|\p{L}{2,12}ing))\)?\.?$/iu;

export interface IngredientRun {
  start: number;
  /** The line after the last ingredient. */
  end: number;
  ingredients: string[];
  amounts: number;
  measured: number;
}

/** One ingredient, or a line between two, with the wrapped lines that belong to it. */
interface Entry {
  lines: string[];
  end: number;
}

/** True for a line that can stand in the list without an amount, as far as one can tell from it. */
function fitsBetween(line: string, next: string | undefined): boolean {
  if (readHeading(line) || isNumbered(line) || line.length > 60) return false;
  const text = withoutBullet(line);
  const goesOnAfter = next !== undefined && amountKind(next) !== null;
  // 'Season salt' is one when the list goes on after it.
  if (startsLikeStep(text) && !isIngredientGroup(text)) return text.length <= 25 && goesOnAfter && !endsSentence(line);
  // So is 'Salt and pepper to taste.', full stop and all.
  return !endsSentence(line) || (/\p{L}/u.test(line) && (goesOnAfter || NO_AMOUNT.test(line)));
}

/** True for a line after the last amount that is still an ingredient. */
function endsList(line: string, next: string | undefined, bulleted: boolean): boolean {
  if (line.endsWith(':')) return false;
  if (bulleted) return isBulleted(line);
  if (isBulleted(line)) return false;
  if (NO_AMOUNT.test(line)) return true;
  // 'Lime wedges', unless the next line shows it to be the start of a sentence.
  return line.split(' ').length <= 3 && !/[.!?,]/.test(line) && next !== undefined && !/^\p{Ll}/u.test(next);
}

/** The ingredients that begin at a line with an amount. */
export function readRun(lines: readonly string[], start: number, wrapping: Wrapping): IngredientRun {
  const entries: Entry[] = [];
  let gap: Entry[] = [];
  const run: IngredientRun = { start, end: start, ingredients: [], amounts: 0, measured: 0 };
  let last: Entry | undefined;
  for (let i = start; i < lines.length && gap.length <= MAX_GAP; i++) {
    const line = lines[i];
    if (last && goesOnInNext(lines[i - 1], line, wrapping)) {
      last.lines.push(line);
      last.end = i + 1;
      continue;
    }
    const kind = amountKind(line);
    if (!kind && !fitsBetween(line, lines[i + 1])) break;
    last = { lines: [line], end: i + 1 };
    gap.push(last);
    if (!kind) continue;
    run.amounts++;
    if (kind === 'measured') run.measured++;
    entries.push(...gap);
    gap = [];
  }
  const bulleted = isBulleted(entries[entries.length - 1].lines[0]);
  for (const entry of gap) {
    if (!endsList(entry.lines[0], lines[entry.end], bulleted)) break;
    entries.push(entry);
  }
  run.end = entries[entries.length - 1].end;
  run.ingredients = entries.map((entry) => joinLines(entry.lines));
  return run;
}

/**
 * The first list of ingredients: two or more lines with an amount, close together. As other lists
 * have numbers too, something must also show that it is food: instructions after it, or measures.
 */
export function findRun(lines: readonly string[], wrapping: Wrapping): IngredientRun | null {
  // Found once, from the end, so that looking for them after each list stays linear.
  const lastWhere = (test: (line: string) => boolean) => lines.reduce((last, line, i) => (test(line) ? i : last), -1);
  const lastCooking = lastWhere((line) => COOKING_WORDS.test(line));
  const lastStep = lastWhere((line) => STEP_WORDS.test(itemText(line)));
  let at = 0;
  while (at < lines.length) {
    if (!amountKind(lines[at]) || (at === 0 && isNumberTitle(lines[0]))) {
      at++;
      continue;
    }
    const run = readRun(lines, at, wrapping);
    const { amounts, measured, end } = run;
    const headed = measured > 0 && end < lines.length && readHeading(lines[end])?.section === 'steps';
    const cooked = headed || lastCooking >= end || (measured >= 2 && lastStep >= end);
    if (amounts >= 2 && (cooked || measured >= 3 || (end === lines.length && measured >= 2))) return run;
    at = end;
  }
  return null;
}
