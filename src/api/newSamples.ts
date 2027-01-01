// Which sample recipes a list kept in this browser has been given. A sample that the app gains later is
// added to the list once; one that the user deleted has been given before, so it stays away. Only a list
// started in the short time that the app had seven samples and wrote nothing down can get one back, once.
import { samplesFor } from '../data/demoRecipes';
import type { Recipe } from '../types/recipe';
import { canonicalSampleId, sampleFor } from './sampleRestore';

/** What a list was given when the app did not write it down yet. */
const FIRST_SAMPLES: readonly unknown[] = [
  'seed-shakshuka',
  'seed-lemon-pasta',
  'seed-miso-salmon',
  'seed-grain-bowl',
  'seed-cookies',
  'seed-hibiscus-spritz',
];

const keyFor = (userId: string) => `recipe-vault.samples.v1.${userId}`;

/** The ids written down. Compared only, never shown, so what else the list may hold does no harm. */
function givenSamples(userId: string): readonly unknown[] {
  const raw = localStorage.getItem(keyFor(userId));
  if (raw === null) return FIRST_SAMPLES;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : FIRST_SAMPLES;
  } catch (err) {
    // Not JSON: something else wrote it, so it says nothing about this list.
    if (err instanceof SyntaxError) return FIRST_SAMPLES;
    throw err;
  }
}

/** The samples this user's list was never given. */
export function samplesNotGiven(userId: string): Recipe[] {
  const given = givenSamples(userId);
  return samplesFor(userId).filter((s) => !given.includes(s.id));
}

/** Writes down that the list has been given every sample. Throws what localStorage.setItem throws. */
export function markSamplesGiven(userId: string): void {
  localStorage.setItem(keyFor(userId), JSON.stringify(samplesFor(userId).map((s) => s.id)));
}

/**
 * The list with those samples added, as new recipes. A list without any sample stays as it is: its user
 * deleted them all. A sample that is in it already, as after "Add back missing samples", is not added
 * again. `wantsSamples`: none is left because the site's owner took them, and not because its user did.
 */
export function withSamples(
  samples: Recipe[],
  recipes: Recipe[],
  userId: string,
  now: string,
  wantsSamples = false
): Recipe[] {
  const present = new Set(recipes.map((r) => canonicalSampleId(r.id)));
  if (!wantsSamples && !samplesFor(userId).some((s) => present.has(s.id))) return recipes;
  return [...samples.filter((s) => !present.has(s.id)).map((s) => sampleFor(s, userId, now)), ...recipes];
}
