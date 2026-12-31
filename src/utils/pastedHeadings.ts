import { named, nameOf } from './pastedLabels';

// The headings that divide a pasted recipe into its parts.

export type Section = 'intro' | 'ingredients' | 'steps' | 'notes' | 'ignored';

const HEADINGS = new Map<string, Section>([
  ...named<Section>('ingredients', "ingredients|ingredient list|you will need|you'll need|what you need|what you will need|what you'll need"),
  ...named<Section>('steps', 'instructions|directions|method|steps|preparation|procedure|cooking instructions|preparation steps|how to make it|how to make|how to do it|what to do|what you do|what you need to do'),
  ...named<Section>('notes', "notes|note|recipe notes|tips|tip|tips & notes|notes & tips|tips and notes|cook's notes|cook's note|chef's notes|recipe tips"),
  ...named<Section>('notes', 'storage|storing|storage tips|how to store|make ahead|make-ahead|make ahead tips|make ahead and storage'),
  ...named<Section>('ignored', 'nutrition|nutrition per serving|nutrition info|nutrition facts|nutrition information|nutritional information|equipment|comments|reviews|leave a comment|leave a reply|leave a review|related recipes|more recipes|you may also like|did you make this recipe?|faq|faqs|about the author'),
]);

/** True when the name (see nameOf) is a heading's. */
export const isHeadingName = (name: string) => HEADINGS.has(name);

/** The heading a line is, with any text after its colon ('Method: Bake it.'), or null. */
export function readHeading(line: string): { section: Section; name: string; rest: string } | null {
  const whole = nameOf(line.replace(/\([^()]*\):?$/, ''));
  const section = HEADINGS.get(whole);
  if (section) return { section, name: whole, rest: '' };
  if (/^\d{1,6} (?:comments|reviews|responses|replies)$/.test(whole)) return { section: 'ignored', name: whole, rest: '' };
  const colon = line.slice(0, 60).indexOf(':');
  const name = colon > 0 ? nameOf(line.slice(0, colon)) : '';
  const inline = HEADINGS.get(name);
  return inline ? { section: inline, name, rest: line.slice(colon + 1).replace(/^[*_ ]+/, '') } : null;
}
