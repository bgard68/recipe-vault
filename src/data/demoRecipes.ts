// The recipes that only the public demo has, after the samples that new accounts start with too. Their
// photos are in samplePhotos.ts; one without a photo shows the picture of its recipe type.
import type { Recipe } from '../types/recipe';
import { DEMO_BAKING_MIX } from './demoBakingMix.ts';
import { DEMO_CHEX_MIX } from './demoChexMix.ts';
import { DEMO_CREAM_CHEESE } from './demoCreamCheese.ts';
import { DEMO_OVEN_DINNERS } from './demoOvenDinners.ts';
import { DEMO_PRESSURE_COOKER } from './demoPressureCooker.ts';
import { DEMO_SIDES } from './demoSides.ts';
import { DEMO_SLOW_COOKER } from './demoSlowCooker.ts';
import { DEMO_SNACKS } from './demoSnacks.ts';
import { DEMO_SOUPS } from './demoSoups.ts';
import { DEMO_SWEETS } from './demoSweets.ts';
import { INITIAL_RECIPES } from './seedRecipes.ts';

/** The demo's own localStorage list (recipesLocal.ts): no account and no local preview uses this id. */
export const DEMO_USER_ID = 'demo-user';

const DEMO_ONLY_RECIPES: readonly Recipe[] = [
  ...DEMO_SWEETS,
  ...DEMO_SLOW_COOKER,
  ...DEMO_OVEN_DINNERS,
  ...DEMO_SOUPS,
  ...DEMO_SNACKS,
  ...DEMO_SIDES,
  ...DEMO_PRESSURE_COOKER,
  ...DEMO_CREAM_CHEESE,
  ...DEMO_BAKING_MIX,
  ...DEMO_CHEX_MIX,
];

/** Every sample recipe there is. */
export const DEMO_RECIPES: readonly Recipe[] = [...INITIAL_RECIPES, ...DEMO_ONLY_RECIPES];

/** The sample recipes of a list kept in this browser: the demo has more than the local preview. */
export function samplesFor(userId: string): readonly Recipe[] {
  return userId === DEMO_USER_ID ? DEMO_RECIPES : INITIAL_RECIPES;
}
