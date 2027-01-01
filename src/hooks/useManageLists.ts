import { useMemo } from 'react';
import { DEMO_RECIPES } from '../data/demoRecipes';
import type { Publication } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { copiesWithoutPhoto, missingBuiltIns } from '../utils/builtInRecipes';
import { fold } from '../utils/searchText';

/** Every word of the search is somewhere in the title. Only the title: that is all the page shows of a recipe. */
function matcher(search: string): (recipe: { title: string }) => boolean {
  const words = fold(search).split(/\s+/).filter(Boolean);
  return ({ title }) => {
    const text = fold(title);
    return words.every((word) => text.includes(word));
  };
}

/** The three lists of "Manage demo", as the search leaves them, and what is still to be copied. */
export function useManageLists(recipes: Recipe[], publications: readonly Publication[], search: string) {
  const others = useMemo(() => {
    const isPublic = new Set(publications.map(({ recipeId }) => recipeId));
    return recipes.filter(({ id }) => !isPublic.has(id)).sort((a, b) => a.title.localeCompare(b.title));
  }, [recipes, publications]);
  const missing = useMemo(() => missingBuiltIns(recipes), [recipes]);
  const photosMissing = useMemo(() => copiesWithoutPhoto(recipes).length, [recipes]);

  return useMemo(() => {
    const matches = matcher(search);
    const isMissing = new Set(missing.map(({ id }) => id));
    // What can still be copied first.
    const builtIn = [...missing, ...DEMO_RECIPES.filter(({ id }) => !isMissing.has(id))];
    return {
      publicOnes: publications.filter(matches),
      others: others.filter(matches),
      otherCount: others.length,
      builtIn: builtIn.filter(matches),
      isMissing,
      photosMissing,
    };
  }, [search, publications, others, missing, photosMissing]);
}

export type ManageLists = ReturnType<typeof useManageLists>;
