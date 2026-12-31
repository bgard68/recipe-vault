import { readHeading } from './pastedHeadings';
import { amountKind, findRun, itemText, readRun, type IngredientRun } from './pastedIngredientRun';
import { LABELS, nameOf, readLabelled, setValue } from './pastedLabels';
import { PASTE_LIMITS } from './pastedLimits';
import { emptyParts, isIngredientGroup } from './pastedParts';
import { endsSentence, isBulleted, isNumbered, joinWrapped, splitSentences, wrappingOf, type Wrapping } from './pastedSentences';
import { COOKING_WORDS, startsLikeStep } from './pastedStepWords';
import { isGreeting, isShortTitle, mayBeGreeting } from './pastedSurroundings';
import { withoutBullet } from './pastedText';

// Puts in the headings a pasted recipe lacks, as in a social media post or the text a phone copies
// from a photo. PlainTextReader then reads it like any other. What a line is can only be guessed
// here, so no line of the recipe is dropped: one that fits nowhere goes to the notes.

/** Stands where the comments on a post begin; withoutPageLines puts it there. */
export const FOOT_MARK = 'Comments';

const EMOJI = '(?![\\u00A9\\u00AE\\u2122])\\p{Extended_Pictographic}[\\uFE0F\\u{1F3FB}-\\u{1F3FF}]{0,2} ?';
const LEADING_EMOJI = new RegExp(`^(?:${EMOJI})+`, 'u');

/** Emoji before a line are its bullet, and a number on a key is a step's number. */
const withPlainMarks = (line: string) => line.replace(/^(\d)\uFE0F?\u20E3 ?/, '$1. ').replace(LEADING_EMOJI, '* ');

/** The section a heading starts. 'Preparation: 20 minutes' is a time, 'Preparation: Mix it.' a heading. */
function sectionOf(line: string) {
  const labelled = readLabelled(line);
  return labelled && setValue(emptyParts(), labelled) !== 'unread' ? undefined : readHeading(line)?.section;
}

/** The introduction and the ingredients, from the lines above the list and the list itself. */
function readTop(above: readonly string[], run: IngredientRun, wrapping: Wrapping) {
  // A heading up here has no section below it, but 'Tips: use ripe ones.' has a text of its own.
  const notes = above.filter((line) => sectionOf(line) && readHeading(line)?.rest);
  const intro = joinWrapped(above.filter((line) => !sectionOf(line)), wrapping, true);
  const isLabel = (line: string, i: number) => LABELS.has(nameOf(line)) || LABELS.has(nameOf(intro[i - 1])) || readLabelled(line) !== null;
  /** 'Leftover rice', 'For the dip:' or '- Salt', right above the first amount. */
  const isListed = (line: string, i: number) =>
    isIngredientGroup(line) ||
    (line.length <= 60 && !endsSentence(line) && !isLabel(line, i) &&
      (/^[-\u2022]/.test(line) || (line.split(' ').length <= 3 && /\p{L}{3}/u.test(line) && isShortTitle(line))));
  let listFrom = intro.length;
  // The first line is the title.
  while (listFrom > 1 && isListed(intro[listFrom - 1], listFrom - 1)) listFrom--;

  const ingredients = intro.splice(listFrom);
  const isChat = intro.length > 0 && (isGreeting(intro[0]) || mayBeGreeting(intro[0]));
  const kept = intro.filter((line, i) => {
    if (i === 0 || isLabel(line, i)) return true;
    if (amountKind(line) === 'measured') ingredients.push(line);
    // Too short for a description, so the reader would drop it.
    else if (!isChat && line.length < PASTE_LIMITS.shortestDescription && /\p{L}{3}/u.test(line)) notes.push(line);
    else return true;
    return false;
  });
  return { intro: kept, ingredients: [...ingredients, ...run.ingredients], notes };
}

/** '1 Melt the butter', '2 Add the milk' with the full stops their numbers lack. */
function withNumberMarks(lines: readonly string[]): string[] {
  let count = 0;
  const marked = lines.map((line) => {
    const number = /^\d{1,2} (?=\p{Lu})/u.exec(line)?.[0];
    if (!number || Number(number) !== count + 1 || !startsLikeStep(line.slice(number.length))) return line;
    count++;
    return `${count}. ${line.slice(number.length)}`;
  });
  return count > 1 ? marked : [...lines];
}

/** 'Tips: use ripe ones.' among the steps is one remark, not where the notes begin. */
function isRemark(line: string): boolean {
  const heading = readHeading(line);
  return heading?.section === 'notes' && heading.rest !== '';
}
const asRemark = (line: string) => (isRemark(line) ? `Note: ${line}` : line);

/** Wrapped lines joined, except in a second list of ingredients, which stays a list. */
function joinAroundLists(lines: readonly string[], wrapping: Wrapping): { text: string; isListed: boolean }[] {
  const isAmount = lines.map((line) => amountKind(line) !== null);
  const joined: { text: string; isListed: boolean }[] = [];
  let prose: string[] = [];
  const endProse = () => {
    for (const text of joinWrapped(prose, wrapping)) joined.push({ text, isListed: false });
    prose = [];
  };
  lines.forEach((line, i) => {
    // An amount alone may be the rest of a sentence.
    if (isAmount[i] && (isAmount[i - 1] || isAmount[i + 1])) {
      endProse();
      joined.push({ text: line, isListed: true });
    } else {
      prose.push(line);
    }
  });
  endProse();
  return joined;
}

/** One line per step: a numbered or bulleted one as it is, other text by its sentences. */
function stepLines(after: readonly string[], wrapping: Wrapping): string[] {
  const lines = withNumberMarks(after);
  const first = lines.findIndex((line) => /^(?:step )?1(?:[.):](?: |$)|$)|^step 1$/i.test(line));
  const steps: string[] = [];
  const unnumbered = first < 0 ? lines : lines.slice(0, first);
  for (const { text, isListed } of joinAroundLists(unnumbered, wrapping)) {
    if (isListed || isBulleted(text)) steps.push(withoutBullet(text));
    else if (isNumbered(text)) steps.push(text);
    else for (const sentence of splitSentences(text, PASTE_LIMITS.textLines + 1)) steps.push(sentence);
  }
  // The reader joins the lines of a numbered step.
  return [...steps, ...lines.slice(unnumbered.length)];
}

const underHeading = (heading: string, lines: readonly string[]) => (lines.length > 0 ? [heading, ...lines.map(asRemark)] : []);

/**
 * For lines with a heading for the steps only: the same with 'Ingredients' above the list that
 * stands before it, or null when there is none. The steps are left as they are.
 */
export function withIngredientsHeading(pasted: readonly string[]): string[] | null {
  const stepsAt = pasted.findIndex((line) => ![undefined, 'ingredients'].includes(sectionOf(line)));
  if (stepsAt < 0 || sectionOf(pasted[stepsAt]) !== 'steps') return null;
  const lines = [...pasted.slice(0, stepsAt).map(withPlainMarks), ...pasted.slice(stepsAt)];
  const wrapping = wrappingOf(lines);
  const run = findRun(lines, wrapping);
  if (!run || run.end > stepsAt) return null;
  const { intro, ingredients, notes } = readTop(lines.slice(0, run.start), run, wrapping);
  // What stands between the list and the heading is most likely more of the list.
  const between = joinAroundLists(lines.slice(run.end, stepsAt), wrapping).map(({ text }) => text);
  return [...intro, 'Ingredients', ...ingredients, ...between, ...lines.slice(stepsAt), ...underHeading('Notes', notes)];
}

/**
 * For lines with a heading for the ingredients only, under which the steps would be read as
 * ingredients: the same with 'Instructions' above the first step, or null when none is clear.
 */
export function withStepsHeading(pasted: readonly string[]): string[] | null {
  const lines = pasted.map(withPlainMarks);
  const headingAt = lines.findIndex((line) => sectionOf(line) === 'ingredients');
  const start = headingAt < 0 ? -1 : lines.findIndex((line, i) => i > headingAt && amountKind(line) !== null);
  if (start < 0 || lines.slice(headingAt + 1, start).some(sectionOf)) return null;
  const wrapping = wrappingOf(lines);
  const { end } = readRun(lines, start, wrapping);
  const next = lines.findIndex((line, i) => i >= end && sectionOf(line) !== undefined && !isRemark(line));
  const after = lines.slice(end, next < 0 ? undefined : next);
  // Ingredients can stand here too, so it must read like instructions and hold no more amounts.
  const isSteps =
    after.length > 0 &&
    startsLikeStep(itemText(after[0])) &&
    after.some((line) => COOKING_WORDS.test(line)) &&
    after.some((line) => endsSentence(line) || isNumbered(line)) &&
    !after.some(amountKind);
  if (!isSteps) return null;
  return [...pasted.slice(0, end), ...underHeading('Instructions', stepLines(after, wrapping)), ...pasted.slice(end + after.length)];
}

/** The lines with the headings they lack, or null when they hold no list of ingredients. */
export function withHeadings(pasted: readonly string[]): string[] | null {
  const lines = pasted.map(withPlainMarks).filter((line) => line !== '* ');
  const wrapping = wrappingOf(lines);
  const run = findRun(lines, wrapping);
  if (!run) return null;
  const { intro, ingredients, notes } = readTop(lines.slice(0, run.start), run, wrapping);
  const steps = stepLines(lines.slice(run.end), wrapping);
  return [...intro, 'Ingredients', ...ingredients, ...underHeading('Instructions', steps), ...underHeading('Notes', notes)];
}
