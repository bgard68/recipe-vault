/**
 * The photo of each sample recipe, by sample id. They are files of the app, not links in the recipes, so
 * no other site is contacted, and accounts that already have the samples show them too.
 *
 * Those with an id above them are from Unsplash, free to use without a credit
 * (https://unsplash.com/license): https://unsplash.com/photos/<id>. The owner made the others with an AI
 * tool. All are cropped to 960 x 600.
 */
export const SAMPLE_PHOTOS: Readonly<Record<string, string>> = {
  // KD93b4XevCQ
  'seed-shakshuka': new URL('../assets/sampleRecipes/shakshuka.webp', import.meta.url).href,
  // Nx3OCfnRit8
  'seed-lemon-pasta': new URL('../assets/sampleRecipes/lemon-pasta.webp', import.meta.url).href,
  // RZV1-tNbHy4
  'seed-miso-salmon': new URL('../assets/sampleRecipes/miso-salmon.webp', import.meta.url).href,
  // kan1EDs7A2Y
  'seed-grain-bowl': new URL('../assets/sampleRecipes/grain-bowl.webp', import.meta.url).href,
  // QoAjF_FKG1s
  'seed-cookies': new URL('../assets/sampleRecipes/cookies.webp', import.meta.url).href,
  // CCowelQ2pLw
  'seed-hibiscus-spritz': new URL('../assets/sampleRecipes/hibiscus-spritz.webp', import.meta.url).href,
  // Y3IuHd3ztMY
  'seed-chicken-spaghetti': new URL('../assets/sampleRecipes/chicken-spaghetti.webp', import.meta.url).href,
  'seed-snickerdoodles': new URL('../assets/sampleRecipes/snickerdoodles.webp', import.meta.url).href,
  'seed-saltine-toffee': new URL('../assets/sampleRecipes/saltine-toffee.webp', import.meta.url).href,
  'seed-cheesy-chicken-chili': new URL('../assets/sampleRecipes/cheesy-chicken-chili.jpg', import.meta.url).href,
  'seed-bean-cheese-dip': new URL('../assets/sampleRecipes/champion-bean-cheese-dip.jpg', import.meta.url).href,
  'seed-mexican-chili': new URL('../assets/sampleRecipes/mexican-chili.jpg', import.meta.url).href,
  'seed-aunt-suzis-meat-loaf': new URL('../assets/sampleRecipes/meat-loaf.jpg', import.meta.url).href,
  'seed-kellis-taco-soup': new URL('../assets/sampleRecipes/taco-soup.jpg', import.meta.url).href,
  'seed-neiman-marcus-casserole': new URL('../assets/sampleRecipes/neiman-marcus-casserole.jpg', import.meta.url).href,
  'seed-stampede-soup': new URL('../assets/sampleRecipes/stampede-soup.jpg', import.meta.url).href,
  'seed-white-trash': new URL('../assets/sampleRecipes/white-trash.jpg', import.meta.url).href,
  'seed-sausage-balls': new URL('../assets/sampleRecipes/sausage-balls.jpg', import.meta.url).href,
  'seed-cream-cheese-sausage-balls': new URL('../assets/sampleRecipes/cream-cheese-sausage-balls.jpg', import.meta.url).href,
  'seed-sweet-potato-casserole': new URL('../assets/sampleRecipes/sweet-potato-casserole.jpg', import.meta.url).href,
  'seed-corned-beef-cabbage': new URL('../assets/sampleRecipes/corned-beef-cabbage.jpg', import.meta.url).href,
  'seed-lizs-baked-spaghetti': new URL('../assets/sampleRecipes/baked-spaghetti.jpg', import.meta.url).href,
  'seed-snickerdoodle-cheesecake-bars': new URL('../assets/sampleRecipes/snickerdoodle-cheesecake-bars.jpg', import.meta.url).href,
  'seed-sausage-stuffed-crescents': new URL('../assets/sampleRecipes/stuffed-crescents.jpg', import.meta.url).href,
  'seed-baking-mix-pancakes': new URL('../assets/sampleRecipes/pancakes-waffles.jpg', import.meta.url).href,
  'seed-baking-mix-biscuits': new URL('../assets/sampleRecipes/buttermilk-biscuits.jpg', import.meta.url).href,
  'seed-brownie-cupcakes': new URL('../assets/sampleRecipes/brownie-cupcakes.jpg', import.meta.url).href,
  'seed-cranberry-orange-scones': new URL('../assets/sampleRecipes/cranberry-orange-scones.jpg', import.meta.url).href,
  'seed-chocolate-espresso-loaf': new URL('../assets/sampleRecipes/chocolate-espresso-loaf.jpg', import.meta.url).href,
  'seed-chicken-broccoli-bake': new URL('../assets/sampleRecipes/chicken-broccoli-bake.jpg', import.meta.url).href,
  // Four crops of one photo.
  'seed-chex-mix-1952': new URL('../assets/sampleRecipes/chex-mix-1952.jpg', import.meta.url).href,
  'seed-chex-mix-1979': new URL('../assets/sampleRecipes/chex-mix-1979.jpg', import.meta.url).href,
  'seed-chex-mix-betty-crocker': new URL('../assets/sampleRecipes/chex-mix-betty-crocker.jpg', import.meta.url).href,
  'seed-chex-mix-play-party-plan': new URL('../assets/sampleRecipes/chex-mix-play-party-plan.jpg', import.meta.url).href,
};
