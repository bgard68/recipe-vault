// Dinners from an electric pressure cooker that only the public demo has (demoRecipes.ts).
import type { Recipe } from '../types/recipe';

export const DEMO_PRESSURE_COOKER: readonly Recipe[] = [
  {
    id: 'seed-corned-beef-cabbage',
    userId: 'browser-user',
    title: 'Instant Pot Corned Beef and Cabbage',
    description: 'Corned beef brisket pressure cooked in Guinness, with red potatoes, carrots and cabbage.',
    category: 'Dinner',
    difficulty: 'Easy',
    prepTime: 20,
    cookTime: 120,
    servings: 6,
    rating: 0,
    favorite: false,
    tags: ['beef', 'instant-pot', 'one-pot', "new year's", 'easter'],
    ingredients: [
      { id: 'cbc-1', amount: '3', unit: 'lb', item: 'corned beef brisket, with its spice packet' },
      { id: 'cbc-2', amount: '1', unit: 'medium', item: 'onion, cut into wedges' },
      { id: 'cbc-3', amount: '1', unit: 'tbsp', item: 'crushed garlic' },
      { id: 'cbc-4', amount: '1 1/2', unit: 'cups', item: 'Guinness beer (12 fl oz), or beef broth' },
      { id: 'cbc-5', amount: '1 1/2', unit: 'lb', item: 'red potatoes' },
      { id: 'cbc-6', amount: '4', unit: 'large', item: 'carrots, peeled and cut' },
      { id: 'cbc-7', amount: '1', unit: 'head', item: 'cabbage, cut into wedges' },
    ],
    steps: [
      'Spread the onion and garlic over the bottom of the Instant Pot and put the trivet in with its handles up. Set the corned beef on the trivet.',
      'Sprinkle the spice packet over and around the beef. Pour the beer in around the edges, so the spices stay on the beef.',
      'Secure the lid. Cook on Manual or Pressure Cook, High Pressure, for 70 minutes, or up to 90 minutes if you want it more tender.',
      'Let the pressure release naturally for 15 minutes, then finish with a quick release.',
      'Lift the beef out by the handles of the trivet. Cover it loosely with foil and let it rest.',
      'Put the potatoes in the pot, then the carrots, then the 6 cabbage wedges on top. It will be packed to the brim.',
      'Secure the lid. Cook on High Pressure for 5 minutes, then do a quick release. It takes about 10 minutes to come to pressure first.',
      'Take the vegetables out with a slotted spoon, and the cabbage with tongs. Slice the beef and serve.',
    ],
    notes:
      'Onion: use a yellow onion. It turns mellow and sweet as it cooks. Beer: Guinness or another dry stout gives the deepest flavor. An Irish red ale or a brown ale is milder and a little sweeter, and an amber lager is the lightest. Skip IPAs and other hoppy beers, which can turn bitter. With beef broth, pick low-sodium, because the meat is already salty. For more than 3 lb of corned beef, add 5 to 10 minutes of pressure cooking for each extra pound: 75 to 80 minutes for 4 lb. The servings, the prep time and the cook time are estimates. The cook time counts coming to pressure and the natural release.',
    createdAt: '2025-02-22T15:00:00.000Z',
    updatedAt: '2025-02-22T15:00:00.000Z',
  },
];
