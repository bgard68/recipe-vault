// Soups that only the public demo has (demoRecipes.ts).
import type { Recipe } from '../types/recipe';

export const DEMO_SOUPS: readonly Recipe[] = [
  {
    id: 'seed-kellis-taco-soup',
    userId: 'browser-user',
    title: "Kelli's Taco Soup",
    description: 'An easy one-pot soup of ground meat, corn, chili beans and tomatoes, seasoned with ranch and taco mix.',
    category: 'Dinner',
    difficulty: 'Easy',
    prepTime: 10,
    cookTime: 30,
    servings: 6,
    rating: 0,
    favorite: false,
    tags: ['soup', 'one-pot', 'weeknight'],
    ingredients: [
      { id: 'ts-1', amount: '1 1/2 to 2', unit: 'lb', item: 'ground meat' },
      { id: 'ts-2', amount: '1', unit: 'large can', item: 'diced tomatoes' },
      { id: 'ts-3', amount: '1 to 2', unit: 'cans', item: 'corn, drained' },
      { id: 'ts-4', amount: '1 to 2', unit: 'cans', item: 'chili beans, not drained' },
      { id: 'ts-5', amount: '1', unit: 'package', item: 'ranch dressing mix' },
      { id: 'ts-6', amount: '1', unit: 'package', item: 'taco seasoning, Williams or Great Value' },
      { id: 'ts-7', amount: '2 to 3', unit: 'pinches', item: 'cumin' },
      { id: 'ts-8', amount: '', unit: '', item: 'chili powder, a heavy sprinkle, to taste (optional)' },
      { id: 'ts-9', amount: '', unit: '', item: 'garlic salt, a heavy sprinkle, to taste' },
      { id: 'ts-10', amount: '1', unit: 'can', item: 'water' },
    ],
    steps: [
      'Brown the ground meat in a large pot, then stir in the ranch and taco seasoning packages.',
      'Add the tomatoes, the drained corn, and the chili beans with their liquid.',
      'Add the cumin, chili powder and garlic salt.',
      'Add the can of water and cook for at least 20 minutes, or until the soup is as thick as you like.',
    ],
    notes: 'The servings and the prep time are estimates. The cook time is 20 minutes of cooking plus an estimate for browning the meat.',
    createdAt: '2025-02-17T15:00:00.000Z',
    updatedAt: '2025-02-17T15:00:00.000Z',
  },
];
