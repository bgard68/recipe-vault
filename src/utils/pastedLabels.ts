import { PASTE_LIMITS } from './pastedLimits';
import type { PastedParts } from './pastedParts';
import { parseMinutes, parseServings } from './pastedTimes';

// The labelled values in a recipe copied off a page: 'Prep time: 20 minutes', 'Serves 4'.

export type Label = 'prep' | 'cook' | 'total' | 'servings' | 'difficulty' | 'category' | 'tags' | 'source' | 'title';

/** Pairs each of the names, given as 'one|two', with a value. */
export const named = <T>(value: T, names: string) => names.split('|').map((name): [string, T] => [name, value]);

export const LABELS = new Map<string, Label>([
  ...named<Label>('prep', 'prep time|preparation time|prep|preparation'),
  ...named<Label>('cook', 'cook time|cooking time|bake time|baking time|cook|bake'),
  ...named<Label>('total', 'total time|total|ready in'),
  ...named<Label>('servings', 'serves|servings|yield|yields|makes'),
  ...named<Label>('difficulty', 'difficulty|difficulty level|skill level'),
  ...named<Label>('category', 'course|category|meal|meal type'),
  ...named<Label>('tags', 'tags|keywords'),
  ...named<Label>('source', 'source|url|link|recipe url|original recipe'),
  ...named<Label>('title', 'title|recipe|recipe name|subject'),
]);

/** The line as a heading or label name: lower case, without markdown marks and a last colon. */
export function nameOf(line: string): string {
  if (line.length > 60) return '';
  return line.toLowerCase().replace(/^[#*_ ]+/, '').replace(/[*_: ]+$/, '').replace(/\u2019/g, "'");
}

/** What became of a label's value: taken, not needed as an earlier one was, or not fitting the label. */
export type Outcome = 'used' | 'repeated' | 'unread';

/** Sets a field to the first value given for it. */
function setOnce<K extends keyof PastedParts>(parts: PastedParts, field: K, value: PastedParts[K] | null): Outcome {
  if (value === null) return 'unread';
  const current = parts[field];
  if (current !== undefined && current !== '' && !(Array.isArray(current) && current.length === 0)) return 'repeated';
  parts[field] = value;
  return 'used';
}

export function setValue(parts: PastedParts, { label, value }: Labelled): Outcome {
  switch (label) {
    case 'prep':
    case 'cook':
    case 'total':
      return setOnce(parts, `${label}Minutes`, parseMinutes(value));
    case 'servings':
      return setOnce(parts, 'servings', value.length > 100 ? null : parseServings([value]));
    case 'difficulty':
      return setOnce(parts, 'difficulty', value);
    case 'category':
      return setOnce(parts, 'categories', [value]);
    case 'tags':
      return setOnce(parts, 'keywords', value.split(',', PASTE_LIMITS.keywords).map((word) => word.replace(/^[ #]+/, '').trim()));
    case 'source':
      return setOnce(parts, 'sourceLinks', /^[a-z]+:/i.test(value) ? [value] : null);
    case 'title':
      return setOnce(parts, 'title', value);
  }
}

/** Labels clear enough to need no colon. */
const CLEAR_LABEL = /^(prep time|preparation time|cook time|cooking time|bake time|baking time|total time|ready in|serves|servings|yields?|makes) (?=\d|about )/i;

export interface Labelled {
  name: string;
  label: Label;
  value: string;
}

/** The label and value in 'Prep time: 20 minutes', 'Serves 4', '4 servings' or a bare link, or null. */
export function readLabelled(line: string): Labelled | null {
  const found = (name: string, value: string): Labelled | null => {
    const label = LABELS.get(name);
    // The word itself says what the number counts: 'Serves 4 as a main, 6 as a starter'.
    return label && value ? { name, label, value: /^serv/.test(name) ? `${name} ${value}` : value } : null;
  };
  const colon = line.slice(0, 40).indexOf(':');
  const labelled = colon > 0 ? found(nameOf(line.slice(0, colon)), line.slice(colon + 1).replace(/^[*_ ]+/, '')) : null;
  if (labelled) return labelled;
  const clear = CLEAR_LABEL.exec(line);
  if (clear) return found(clear[1].toLowerCase(), line.slice(clear[0].length));
  if (/^\d{1,4} servings?$/i.test(line)) return found('yield', line);
  return /^https?:\/\/[^ ]+$/i.test(line) ? found('source', line) : null;
}

const PLAIN_SERVINGS = /^(?:serv\w+ )?(?:about )?\d+(?: ?(?:-|\u2013|to) ?\d+)?(?: (?:servings?|people|persons|portions))?\.?$/i;

/**
 * True for a label that cannot be an instruction. 'Bake: 30 minutes' and 'Serves 4 with rice' can,
 * and are left among the steps.
 */
export function isClearInSteps({ name, label, value }: Labelled): boolean {
  if (/^(?:prep|preparation|cook|bake|total|meal|link)$/.test(name)) return false;
  return label !== 'servings' || PLAIN_SERVINGS.test(value);
}

/**
 * True for a label alone on its line whose value may be the next line. Among the ingredients or
 * steps that line may be one of them, so there only labels whose value can be told from one wait.
 */
export function mayWait(name: string, section: string): boolean {
  const label = LABELS.get(name);
  if (!label || label === 'title') return false;
  if (section === 'steps') return / time$/.test(name);
  return section === 'intro' || !['category', 'difficulty', 'tags'].includes(label);
}

/** True when the line after a waiting label is its value, not the next ingredient or step. */
export function fitsWaiting({ label, value }: Labelled, section: string): boolean {
  if (section === 'intro') return true;
  if (label === 'servings') return PLAIN_SERVINGS.test(value);
  // '2' alone may be the next step's number.
  return section !== 'steps' || /[a-z]/i.test(value);
}
