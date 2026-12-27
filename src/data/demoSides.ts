// Side dishes that only the public demo has (demoRecipes.ts).
import type { Recipe } from '../types/recipe';

export const DEMO_SIDES: readonly Recipe[] = [
  {
    id: 'seed-sweet-potato-casserole',
    userId: 'browser-user',
    title: 'Sweet Potato Casserole',
    description: 'Mashed sweet potatoes baked under brown sugar pecans, marshmallows, or both.',
    category: 'Side',
    difficulty: 'Easy',
    prepTime: 30,
    cookTime: 60,
    servings: 8,
    rating: 0,
    favorite: false,
    tags: ['sweet-potato', 'casserole', 'thanksgiving'],
    ingredients: [
      { id: 'sp-1', amount: '3', unit: 'lb', item: 'sweet potatoes, peeled and cut into 1-inch chunks' },
      { id: 'sp-2', amount: '1/4', unit: 'cup', item: 'unsalted butter, melted, for the potatoes' },
      { id: 'sp-3', amount: '1/2', unit: 'cup', item: 'packed light brown sugar, for the potatoes' },
      { id: 'sp-4', amount: '3/4', unit: 'tsp', item: 'salt' },
      { id: 'sp-5', amount: '1/8', unit: 'tsp', item: 'ground nutmeg' },
      { id: 'sp-6', amount: '2', unit: 'large', item: 'eggs, lightly beaten' },
      { id: 'sp-7', amount: '1/4', unit: 'cup', item: 'unsalted butter, for the pecan topping' },
      { id: 'sp-8', amount: '1', unit: 'cup', item: 'packed light brown sugar, for the pecan topping' },
      { id: 'sp-9', amount: '1/3', unit: 'cup', item: 'all-purpose flour, for the pecan topping' },
      { id: 'sp-10', amount: '1', unit: 'tsp', item: 'ground cinnamon, for the pecan topping' },
      { id: 'sp-11', amount: '1', unit: 'cup', item: 'pecans, coarsely chopped, for the pecan topping' },
      { id: 'sp-12', amount: '2 to 3', unit: 'cups', item: 'mini marshmallows (only for the marshmallow options)' },
    ],
    steps: [
      'Boil the sweet potatoes for 20 to 25 minutes, until very tender. Drain and let cool.',
      'Heat the oven to 350°F (175°C), with a rack in the middle.',
      'Mash the potatoes. Mix in the melted butter, brown sugar, salt and nutmeg, then the eggs. A few lumps are fine. Spread in a 2-quart baking dish.',
      'Choose one topping: this step or one of the next two. Pecan topping: melt the butter and stir in the brown sugar, flour and cinnamon until clumpy. Add the pecans. Scatter it over the potatoes and bake uncovered for about 40 minutes, until browned.',
      'OR marshmallow topping: skip the pecan topping. Bake the potatoes for about 30 minutes, until hot and set. Cover with 2 to 3 cups of mini marshmallows and bake about 10 minutes more, until puffed and golden.',
      'OR half and half: make half the pecan topping and scatter it over one side of the dish. Bake for about 30 minutes. Cover the other side with 1 to 1 1/2 cups of mini marshmallows and bake about 10 minutes more, until puffed and golden.',
      'Let cool slightly before serving.',
    ],
    notes:
      '3 lb is about 3 large sweet potatoes. Buy only what your topping needs. Half the pecan topping is 2 tbsp butter, 1/2 cup brown sugar, 2 tbsp plus 2 tsp flour, 1/2 tsp cinnamon and 1/2 cup pecans. Add marshmallows only for the last 10 minutes and watch them, because they brown fast. With marshmallows, you can cut the brown sugar in the potatoes to 1/4 cup. The pecan version is from Once Upon a Chef. The two marshmallow options are not from that recipe and have not been tested.',
    sourceUrl: 'https://www.onceuponachef.com/recipes/sweet-potato-casserole.html',
    createdAt: '2025-02-21T15:00:00.000Z',
    updatedAt: '2025-02-21T15:00:00.000Z',
  },
];
