// Savory snacks from the oven that only the public demo has (demoRecipes.ts).
import type { Recipe } from '../types/recipe';

export const DEMO_SNACKS: readonly Recipe[] = [
  {
    id: 'seed-sausage-balls',
    userId: 'browser-user',
    title: 'Sausage Balls',
    description: 'Baked bites of pork sausage, baking mix and sharp cheddar, for breakfast or a party.',
    category: 'Snack',
    difficulty: 'Easy',
    prepTime: 10,
    cookTime: 20,
    servings: 15,
    rating: 0,
    favorite: false,
    tags: ['sausage', 'party', 'breakfast', 'holiday', 'baking-mix'],
    ingredients: [
      { id: 'sb-1', amount: '1', unit: 'lb', item: 'ground pork sausage, at room temperature' },
      { id: 'sb-2', amount: '2', unit: 'cups', item: 'Pioneer Buttermilk Baking Mix' },
      { id: 'sb-3', amount: '12', unit: 'oz', item: 'Cracker Barrel sharp cheddar, from a block, freshly grated' },
    ],
    steps: [
      'Heat the oven to 350°F (175°C).',
      'Work the sausage and baking mix together in a large bowl with your hands until no dry mix is left.',
      'Add the cheddar and keep mixing until it all holds together. Do not add liquid, even if it looks dry at first.',
      'Roll into about 30 balls, 1 1/2 inches wide, and set them on a rimmed baking sheet.',
      'Bake for 20 to 25 minutes, until golden brown and 160°F (71°C) in the center.',
    ],
    notes:
      'Makes about 30, counted here as 2 a serving. To make ahead, keep the unbaked balls covered in the fridge for up to 24 hours, or freeze them for up to 3 months and bake from frozen, about 5 minutes longer.',
    sourceUrl: 'https://www.allrecipes.com/recipe/21649/sausage-balls/',
    createdAt: '2025-02-19T15:00:00.000Z',
    updatedAt: '2025-02-19T15:00:00.000Z',
  },
  {
    id: 'seed-cream-cheese-sausage-balls',
    userId: 'browser-user',
    title: 'Cream Cheese Sausage Balls',
    description: 'Hot sausage and cheddar bites, with cream cheese in the dough. Only four ingredients.',
    category: 'Snack',
    difficulty: 'Easy',
    prepTime: 15,
    cookTime: 18,
    servings: 20,
    rating: 0,
    favorite: false,
    tags: ['sausage', 'party', 'holiday', 'snack', 'breakfast', 'baking-mix'],
    ingredients: [
      { id: 'cb-1', amount: '1', unit: 'lb', item: 'hot sausage, uncooked' },
      { id: 'cb-2', amount: '1', unit: '(8 oz) package', item: 'cream cheese, softened' },
      { id: 'cb-3', amount: '1 1/4', unit: 'cups', item: 'Bisquick' },
      { id: 'cb-4', amount: '1', unit: 'cup', item: 'Cracker Barrel sharp cheddar, from a block, freshly grated' },
    ],
    steps: [
      'Heat the oven to 400°F (205°C).',
      'Mix everything until well combined. A stand mixer with a dough hook makes this easy.',
      'Roll into 1-inch balls and set them on a rimmed baking sheet.',
      'Bake for 18 to 22 minutes, until brown and 160°F (71°C) in the center.',
    ],
    notes:
      'Makes about 5 dozen, counted here as 3 a serving. The unbaked balls can be frozen. Bake them from frozen for a few minutes longer.',
    sourceUrl: 'https://www.plainchicken.com/cream-cheese-sausage-balls-football/',
    createdAt: '2025-02-20T15:00:00.000Z',
    updatedAt: '2025-02-20T15:00:00.000Z',
  },
];
