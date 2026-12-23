// The recipes that only the public demo has, after the samples that new accounts start with too. Their
// photos are in samplePhotos.ts.
import type { Recipe } from '../types/recipe';
import { INITIAL_RECIPES } from './seedRecipes.ts';

/** The demo's own localStorage list (recipesLocal.ts): no account and no local preview uses this id. */
export const DEMO_USER_ID = 'demo-user';

const DEMO_ONLY_RECIPES: Recipe[] = [
  {
    id: 'seed-snickerdoodles',
    userId: 'browser-user',
    title: 'Snickerdoodles',
    description: 'Cinnamon sugar cookies with soft centers. The dough needs no chilling.',
    category: 'Baking',
    difficulty: 'Easy',
    prepTime: 15,
    cookTime: 24,
    servings: 24,
    rating: 0,
    favorite: false,
    tags: ['cookies', 'cinnamon', 'dessert'],
    ingredients: [
      { id: 'sd-1', amount: '1', unit: 'cup', item: 'unsalted butter, softened but still slightly cool' },
      { id: 'sd-2', amount: '1 1/2', unit: 'cups', item: 'granulated sugar' },
      { id: 'sd-3', amount: '1', unit: 'large', item: 'egg' },
      { id: 'sd-4', amount: '1', unit: '', item: 'egg yolk' },
      { id: 'sd-5', amount: '1/2', unit: 'tsp', item: 'vanilla extract' },
      { id: 'sd-6', amount: '3', unit: 'cups', item: 'all-purpose flour, spooned into the cup and leveled' },
      { id: 'sd-7', amount: '1 1/2', unit: 'tsp', item: 'cream of tartar' },
      { id: 'sd-8', amount: '1', unit: 'tsp', item: 'baking soda' },
      { id: 'sd-9', amount: '1', unit: 'tsp', item: 'cornstarch (optional)' },
      { id: 'sd-10', amount: '3/4', unit: 'tsp', item: 'table salt' },
      { id: 'sd-11', amount: '1/2', unit: 'tsp', item: 'ground cinnamon' },
      { id: 'sd-12', amount: '1/4', unit: 'cup', item: 'granulated sugar, for the coating' },
      { id: 'sd-13', amount: '1', unit: 'tbsp', item: 'ground cinnamon, for the coating' },
    ],
    steps: [
      'Heat the oven to 350°F (175°C) and line two baking sheets with parchment.',
      'In a big bowl, beat the butter and the sugar for the dough on speed 2–3 for 1–2 minutes, until smooth and creamy with no lumps.',
      'Add the egg, yolk and vanilla. Mix on speed 1–2 for 30–60 seconds, then scrape the bowl.',
      'In a medium bowl, whisk the flour, cream of tartar, baking soda, cornstarch, salt and the cinnamon for the dough for about 30 seconds.',
      "Add the dry mix to the big bowl about 1 cup at a time, on speed 1. Scrape the bowl as you go, and stop when you can't see dry flour. The dough will be thick.",
      'Stir the sugar and cinnamon for the coating together in a small bowl.',
      'Roll the dough into 2-tablespoon balls, about 1 1/2 inches across. Coat them in the cinnamon sugar and place them 2 inches apart.',
      'Bake one sheet at a time on the center rack for 11–12 minutes, checking at 9. The edges should be set and the centers still a little soft.',
      'Cool completely on the baking sheet. Let a sheet cool before you put more dough on it.',
    ],
    notes:
      'Makes 21–24 cookies. 1 cup of butter is 2 sticks. To freeze: baked cookies keep for up to 3 months. Or freeze the dough balls without the coating, then coat them and bake from frozen, 1–2 minutes longer.',
    sourceUrl: 'https://sugarspunrun.com/snickerdoodles/',
    createdAt: '2025-02-09T15:00:00.000Z',
    updatedAt: '2025-02-09T15:00:00.000Z',
  },
  {
    id: 'seed-saltine-toffee',
    userId: 'browser-user',
    title: 'Christmas Crack',
    description: 'Saltine toffee: crisp salted crackers under buttery brown sugar toffee and a layer of chocolate.',
    category: 'Dessert',
    difficulty: 'Easy',
    // With the half hour in the fridge.
    prepTime: 45,
    cookTime: 10,
    servings: 20,
    rating: 0,
    favorite: false,
    tags: ['christmas', 'candy', 'chocolate'],
    ingredients: [
      { id: 'st-1', amount: '40', unit: '', item: 'salted saltine crackers, or enough to cover the pan' },
      { id: 'st-2', amount: '1', unit: 'cup', item: 'unsalted butter' },
      { id: 'st-3', amount: '1', unit: 'cup', item: 'packed light brown sugar' },
      { id: 'st-4', amount: '2', unit: 'cups', item: 'semisweet chocolate chips' },
      { id: 'st-5', amount: '1/2', unit: 'cup', item: 'chopped pecans (optional)' },
      { id: 'st-6', amount: '', unit: '', item: 'holiday sprinkles (optional)' },
    ],
    steps: [
      'Heat the oven to 400°F (205°C). Line a 10×15-inch rimmed baking sheet with foil and grease the foil lightly.',
      'Cover the foil with one layer of crackers. Break some to fit the gaps.',
      'Stir the butter and brown sugar in a medium saucepan over medium heat until melted and smooth. When it is boiling all over, keep it boiling for 3 minutes and never stop stirring.',
      'Pour it over the crackers right away and spread it to the edges. It is very hot. Bake 5 minutes, until the whole pan bubbles.',
      'Scatter the chocolate chips on top and wait 3 minutes for them to soften. Spread them into an even layer, then add the pecans and sprinkles while the chocolate is soft.',
      'Cool to room temperature, then chill about 30 minutes, until firm. Pull off the foil and break the toffee into pieces.',
    ],
    notes:
      'Lay out the crackers before you melt the butter: the toffee is only easy to spread while it is hot. 1 cup of butter is 2 sticks. Swaps: Town House Club buttery crackers instead of the saltines, and Ghirardelli 60% cacao bittersweet chips (brown bag) instead of the semisweet.',
    createdAt: '2025-02-10T15:00:00.000Z',
    updatedAt: '2025-02-10T15:00:00.000Z',
  },
];

/** Every sample recipe there is. */
export const DEMO_RECIPES: readonly Recipe[] = [...INITIAL_RECIPES, ...DEMO_ONLY_RECIPES];

/** The sample recipes of a list kept in this browser: the demo has more than the local preview. */
export function samplesFor(userId: string): readonly Recipe[] {
  return userId === DEMO_USER_ID ? DEMO_RECIPES : INITIAL_RECIPES;
}
