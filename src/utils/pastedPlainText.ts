import { parsePastedIngredient } from './pastedAmount';
import { withoutCardButtons } from './pastedCardButtons';
import { fitsWaiting, isClearInSteps, mayWait, named, nameOf, readLabelled, setValue, type Labelled, type Outcome } from './pastedLabels';
import { PASTE_LIMITS, RECIPE_LIMITS } from './pastedLimits';
import { emptyParts, isGroupHeading, isIngredientGroup, type PastedParts } from './pastedParts';
import { endWithoutSignOff, isExclaimedTitle, isGreeting, isShortTitle, mayBeGreeting } from './pastedSurroundings';
import { cleanLines } from './pastedText';

// Reads a recipe from text copied off a page, one line at a time, by its headings and labels.

type Section = 'intro' | 'ingredients' | 'steps' | 'notes' | 'ignored';

const HEADINGS = new Map<string, Section>([
  ...named<Section>('ingredients', "ingredients|ingredient list|you will need|you'll need|what you need|what you will need|what you'll need"),
  ...named<Section>('steps', 'instructions|directions|method|steps|preparation|procedure|cooking instructions|preparation steps|how to make it|how to make|how to do it|what to do|what you do|what you need to do'),
  ...named<Section>('notes', "notes|note|recipe notes|tips|tip|tips & notes|notes & tips|tips and notes|cook's notes|cook's note|chef's notes|recipe tips"),
  ...named<Section>('notes', 'storage|storing|storage tips|how to store|make ahead|make-ahead|make ahead tips|make ahead and storage'),
  ...named<Section>('ignored', 'nutrition|nutrition per serving|nutrition info|nutrition facts|nutrition information|nutritional information|equipment|comments|reviews|leave a comment|leave a reply|leave a review|related recipes|more recipes|you may also like|did you make this recipe?|faq|faqs|about the author'),
]);

/** Buttons, adverts and video labels that a copied page leaves around and inside the recipe. Only the line itself is skipped. */
const PAGE_LINES = new Set(
  (
    'jump to recipe|print recipe|print|save|save recipe|share|pin|pin recipe|rate this recipe|skip to content|menu|home|recipes|search|' +
    'advertisement|advert|ad|ads|sponsored|video|recipe video|watch the video'
  ).split('|')
);

/** The page's own small print. '(c)' alone may letter a step, so there it takes a year. */
const COPYRIGHT = /^(?:\u00A9|copyright\b|\(c\) ?\d{4})|\ball rights reserved\.?$/i;

/** The heading a line is, with any text after its colon ('Method: Bake it.'), or null. */
function readHeading(line: string): { section: Section; name: string; rest: string } | null {
  const whole = nameOf(line.replace(/\([^()]*\):?$/, ''));
  const section = HEADINGS.get(whole);
  if (section) return { section, name: whole, rest: '' };
  if (/^\d{1,6} (?:comments|reviews|responses|replies)$/.test(whole)) return { section: 'ignored', name: whole, rest: '' };
  const colon = line.slice(0, 60).indexOf(':');
  const name = colon > 0 ? nameOf(line.slice(0, colon)) : '';
  const inline = HEADINGS.get(name);
  return inline ? { section: inline, name, rest: line.slice(colon + 1).replace(/^[*_ ]+/, '') } : null;
}

const BULLET = /^(?:[-*+\u2022\u2023\u25E6\u25AA\u25CF\u25CB\u25A2\u25A1\u2610\u2611\u2713\u2714\u00B7\u2013\u2014]|\[[ x]?\]) ?/i;
const STEP_NUMBER = /^(?:(?:step )?\d{1,3}[.):](?= |$)|step \d{1,3}$|\d{1,3}$) ?/i;

/** A step's usual first words, to notice one among text that is being left out. */
const STEP_WORDS =
  /^(?:add|allow|arrange|bake|beat|blend|boil|bring|brush|chill|chop|combine|cook|cool|cover|cut|dice|drain|drizzle|fill|fold|fry|garnish|grease|grill|heat|knead|lay|leave|let|line|lower|melt|mix|place|pour|preheat|press|put|reduce|refrigerate|remove|repeat|rest|return|roast|roll|season|serve|set|simmer|slice|spoon|spread|sprinkle|stir|strain|take|tip|top|toss|transfer|turn|whisk)\b/i;
/** Counts that are not ingredients: '12 g fat', '300 kcal', '5 stars', '2 days ago'. */
const OTHER_COUNTS =
  /\b(?:kcal|cal|calories|kj|mg|mcg|fat|saturates|carb\w*|protein|fibre|fiber|sodium|cholesterol|stars?|votes?|ratings?|likes?|ago)\b|\d ?g (?:of )?(?:sugars?|salt)\b/i;

function looksLikeRecipe(line: string): boolean {
  const text = line.replace(BULLET, '');
  if (/^(?:step )?\d{1,3}[.):] /i.test(text) || STEP_WORDS.test(text)) return true;
  return !OTHER_COUNTS.test(text) && parsePastedIngredient(text).amount !== '';
}

/** Collects the lines of a paste into parts, following its headings. */
class PlainTextReader {
  readonly parts = emptyParts();
  private section: Section = 'intro';
  /** A line that is only a label, such as 'Cook time'; its value is the next line. */
  private pending: string | undefined;
  private numbered = false;
  private stepStarts = true;
  /** The last step number, and whether it stood on a line of its own. */
  private lastNumber = 0;
  private numbersAlone = false;
  /** Where the text now being ignored began, and whether only small print said to ignore it. */
  private ignoredFrom: Section = 'intro';
  private afterSmallPrint = false;
  /** The paste began as an email does: 'Hi Sam,'. */
  private greeted = false;
  /** A first line such as 'Hello Sam', which is the title unless another one follows. */
  private titleOrGreeting = '';
  private readonly introLines: string[] = [];

  readLine(line: string): void {
    if (PAGE_LINES.has(nameOf(line))) return;
    if (this.pending) {
      const label = this.pending;
      this.pending = undefined;
      const labelled = readHeading(line) ? null : readLabelled(`${label}: ${line}`);
      if (labelled && fitsWaiting(labelled, this.section) && this.take(labelled) === 'used') return;
      this.addUnread(label);
    }
    if (COPYRIGHT.test(line)) {
      // After a numbered step or the notes a footer follows; anywhere else only this line is skipped.
      if (this.section === 'notes' || (this.section === 'steps' && this.numbered && !this.stepStarts)) this.ignore(true);
      return;
    }
    if (this.section === 'ignored' && this.isNextStep(line)) this.section = 'steps';
    if (this.section !== 'ignored' && this.section !== 'notes' && this.readLabels(line)) return;

    const heading = readHeading(line);
    if (heading) {
      // 'Note: use ripe tomatoes' among the steps is one remark, not where the steps end.
      if (heading.rest && /^(?:note|tip)$/.test(heading.name)) this.parts.notes.push(heading.rest);
      // Nor do 'Preparation: 20 minutes' and 'Equipment: a whisk' there start a section.
      else if (heading.rest && this.section === 'steps' && /^(?:preparation|equipment)$/.test(heading.name)) {
        this.addLine(line);
      } else if (heading.section === 'ignored') {
        // '12 reviews' among the ingredients is the page's rating, not where its comments begin.
        if (this.section !== 'ingredients' || !/^\d/.test(heading.name)) this.ignore(false);
        if (heading.rest) this.addLine(heading.rest);
      } else {
        this.section = heading.section;
        if (heading.rest) this.addLine(heading.rest);
      }
      return;
    }
    this.addLine(line);
  }

  finish(): PastedParts {
    if (this.pending) this.addUnread(this.pending);
    // Taken for chat above, as it may have been, but nothing else was the title. The last such
    // line, because the title comes after the chat: 'Merry Christmas!', then 'Plum Pie!'.
    const exclaimed = this.parts.title ? -1 : this.introLines.map(isExclaimedTitle).lastIndexOf(true);
    if (exclaimed >= 0) [this.parts.title] = this.introLines.splice(exclaimed, 1);
    this.parts.title ||= this.titleOrGreeting;
    const sentences = this.introLines.filter((line) => line.length >= 25);
    if (sentences.length === 1) this.parts.description = sentences[0];
    else if (sentences.length > 1) this.parts.storyLeftOut = true;
    return this.parts;
  }

  private ignore(afterSmallPrint: boolean): void {
    if (this.section !== 'ignored') this.ignoredFrom = this.section;
    this.section = 'ignored';
    this.afterSmallPrint = afterSmallPrint;
  }

  /** True for the step that follows the last one read, so the steps go on after what broke into them. */
  private isNextStep(line: string): boolean {
    if (this.ignoredFrom !== 'steps' || !this.numbered) return false;
    const number = STEP_NUMBER.exec(line)?.[0];
    if (!number || (/^\d+ ?$/.test(number) && !this.numbersAlone)) return false;
    return parseInt(number.replace(/^step /i, ''), 10) === this.lastNumber + 1;
  }

  /** Notes that a line left out may have been part of the recipe, for a warning. */
  private skip(line: string): void {
    if (this.ignoredFrom === 'intro' || this.parts.linesSkipped) return;
    this.parts.linesSkipped = this.afterSmallPrint || this.ignoredFrom === 'ingredients' || looksLikeRecipe(line);
  }

  /** Keeps a label's value. A title stands above a recipe's labels, so 'Hello Sunshine' there was one. */
  private take(labelled: Labelled): Outcome {
    const outcome = setValue(this.parts, labelled);
    if (outcome === 'used') this.parts.title ||= this.titleOrGreeting;
    return outcome;
  }

  /**
   * Label lines, such as 'Prep: 10 min | Cook: 20 min | Serves 4'. True when the line is done with.
   * Among the steps that is only when a clear label's value was used, so that no step is lost.
   */
  private readLabels(line: string): boolean {
    const inSteps = this.section === 'steps';
    const pieces = line.length <= 300 ? line.split(/ ?[|\u2022] ?/).filter(Boolean) : [line];
    const labelled = (pieces.length > 1 ? pieces : [line]).map(readLabelled);
    const [first] = labelled;
    if (first) {
      if (inSteps && !labelled.every((one) => one && isClearInSteps(one))) return false;
      const outcomes = labelled.map((one) => (one ? this.take(one) : 'unread'));
      if (inSteps) return outcomes.includes('used');
      // 'Total: 500 g' may be an ingredient; 'Cook time: overnight' and 'Yield: 1 loaf' are not.
      return outcomes[0] !== 'unread' || first.label === 'servings' || / time$|^ready in$/.test(first.name);
    }

    const name = nameOf(line);
    // 'Preparation' alone is a heading, and 'Bake' among the steps is one of them.
    if (HEADINGS.has(name) || !mayWait(name, this.section)) return false;
    this.pending = line.replace(/[*_: ]+$/, '');
    return true;
  }

  /** A label whose value never came. Among ingredients or steps the line may be one of them. */
  private addUnread(line: string): void {
    if (this.section !== 'intro') this.addLine(line);
  }

  private addLine(line: string): void {
    const { parts } = this;
    switch (this.section) {
      case 'ingredients': {
        const text = line.replace(BULLET, '').replace(/^\d{1,3}[.)] /, '');
        if (isIngredientGroup(text)) parts.groupHeadings++;
        else if (text && parts.ingredients.length <= RECIPE_LIMITS.MaxIngredients) parts.ingredients.push(text);
        return;
      }
      case 'steps':
        this.addStep(line.replace(BULLET, ''));
        return;
      case 'notes': {
        const text = line.replace(BULLET, '');
        if (text) parts.notes.push(text);
        return;
      }
      case 'ignored':
        this.skip(line);
        return;
      case 'intro':
        this.addIntro(line);
    }
  }

  private addStep(line: string): void {
    const { steps } = this.parts;
    const number = STEP_NUMBER.exec(line);
    const text = number ? line.slice(number[0].length) : line;
    if (number) {
      this.numbered = true;
      this.stepStarts = true;
      this.lastNumber = parseInt(number[0].replace(/^step /i, ''), 10);
      this.numbersAlone = /^\d+ ?$/.test(number[0]);
    }
    if (!text) return;
    if (isGroupHeading(text)) {
      this.parts.groupHeadings++;
      this.stepStarts = true;
    } else if (this.numbered && !this.stepStarts && steps.length > 0) {
      // Among numbered steps, a line without a number goes on with the step before it.
      if (steps[steps.length - 1].length <= RECIPE_LIMITS.MaxStepLength) steps[steps.length - 1] += ` ${text}`;
    } else {
      if (steps.length <= RECIPE_LIMITS.MaxSteps) steps.push(text);
      this.stepStarts = false;
    }
  }

  private addIntro(line: string): void {
    // The end is trimmed by hand: /[* ]+$/ takes quadratic time on a long run in mid-line.
    let end = line.length;
    while (end > 0 && '* '.includes(line[end - 1])) end--;
    const text = line.slice(0, end).replace(/^[#* ]+/, '');
    if (!text) return;
    if (!this.parts.title && isGreeting(text)) {
      this.greeted = true;
      return;
    }
    if (!this.parts.title && !this.titleOrGreeting && mayBeGreeting(text)) {
      this.titleOrGreeting = text;
      this.greeted = true;
      return;
    }
    // After a greeting, 'Here is the pie you asked about.' is the email's chat, not the title.
    const isChat = this.greeted && /[.!?:,]$/.test(text);
    // A longer line is the description of the recipe that 'Hello Sunshine' named.
    if (!this.parts.title && !isChat && !isShortTitle(text)) this.parts.title = this.titleOrGreeting;
    if (this.parts.title || isChat) this.introLines.push(text);
    else this.parts.title = text;
  }
}

export function readPlainText(input: string): PastedParts {
  const lines = cleanLines(input);
  const end = endWithoutSignOff(lines, (line) => STEP_WORDS.test(line));
  const reader = new PlainTextReader();
  for (const line of withoutCardButtons(lines.slice(0, Math.min(end, PASTE_LIMITS.textLines)))) reader.readLine(line);
  const parts = reader.finish();
  parts.cutShort = end > PASTE_LIMITS.textLines;
  return parts;
}
