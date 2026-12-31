/** A holiday the recipe form suggests and the list can be filtered by. It is stored as an ordinary tag. */
export interface Holiday {
  /** What the user reads. */
  name: string;
  /** What is saved with the recipe, in lower case like the other suggested tags. */
  tag: string;
}

/** In the order they fall in the year. Some move, so the order is approximate. */
export const HOLIDAYS: readonly Holiday[] = [
  { name: "New Year's", tag: "new year's" },
  { name: "Valentine's Day", tag: "valentine's day" },
  { name: 'Passover', tag: 'passover' },
  { name: 'Easter', tag: 'easter' },
  { name: '4th of July', tag: '4th of july' },
  { name: 'Halloween', tag: 'halloween' },
  { name: 'Diwali', tag: 'diwali' },
  { name: 'Thanksgiving', tag: 'thanksgiving' },
  { name: 'Hanukkah', tag: 'hanukkah' },
  { name: 'Christmas', tag: 'christmas' },
];

/** People type "New Years", "new year’s" and "#New Year's" for the same holiday. */
const keyOf = (tag: string) =>
  tag.trim().toLowerCase().replace(/^#/, '').trim().replace(/['’]/g, '').replace(/\s+/g, ' ');

const BY_KEY = new Map(HOLIDAYS.map((holiday) => [keyOf(holiday.tag), holiday]));

/** The holiday a recipe's tag stands for, however it was typed, or undefined for any other tag. */
export function holidayOf(tag: string): Holiday | undefined {
  return BY_KEY.get(keyOf(tag));
}

/** The holidays these recipes are tagged with, each once, in the order of the list above. */
export function holidaysIn(recipes: readonly { tags: readonly string[] }[]): Holiday[] {
  const used = new Set(recipes.flatMap((recipe) => recipe.tags.map(holidayOf)));
  return HOLIDAYS.filter((holiday) => used.has(holiday));
}
