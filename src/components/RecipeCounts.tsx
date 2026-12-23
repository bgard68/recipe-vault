import { useEffect, useState } from 'react';

export interface RecipeCountsProps {
  recipeCount: number;
  favoriteCount: number;
  /** What the search and filters found; without it there are none. */
  matches?: { count: number; areClose: boolean };
}

const counted = (count: number, one: string, more: string) => `${count} ${count === 1 ? one : more}`;

/** Long enough that a screen reader is not interrupted at every key. */
const TYPING_PAUSE_MS = 1000;

/** The text once it has stayed the same for a moment. None is taken over at once, so that no old text comes back. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), text ? TYPING_PAUSE_MS : 0);
    return () => clearTimeout(timer);
  }, [text]);
  return text && settled;
}

/** How many recipes there are, or how many of them the search and filters found. */
export function RecipeCounts({ recipeCount, favoriteCount, matches }: RecipeCountsProps) {
  let found = '';
  if (matches?.areClose) found = counted(matches.count, 'close match', 'close matches');
  else if (matches) found = `${matches.count} of ${counted(recipeCount, 'recipe', 'recipes')}`;
  const announced = useSettled(found);
  return (
    <>
      <p className="hero-subtitle">
        {found ||
          `${counted(recipeCount, 'saved recipe', 'saved recipes')} · ${counted(favoriteCount, 'favorite', 'favorites')}`}
      </p>
      <span className="sr-only" role="status">
        {announced}
      </span>
    </>
  );
}
