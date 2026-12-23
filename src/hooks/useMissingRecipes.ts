import { useEffect, useRef, useState } from 'react';
import type { MealPlanEntry } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import type { RefreshOutcome } from './useRecipes';

/**
 * What is known of a planned recipe that is not on the list. It may have been added in another tab
 * or on another device since the list was loaded, so it counts as deleted only once a list read
 * after that does not have it either. 'failed': that list could not be read.
 */
export type MissingState = 'looking' | 'deleted' | 'failed';

export interface MissingRecipes {
  stateOf: (recipeId: string) => MissingState;
  /** Looks for these planned recipes, unless that was done or is under way. Safe on every render. */
  look: (recipeIds: string[]) => void;
}

interface UseMissingRecipesOptions {
  /** The whole meal plan: one look answers for every week of it. */
  entries: MealPlanEntry[];
  recipes: Recipe[];
  /** The meal plan is on screen. Opening it again tries again what failed. */
  shown: boolean;
  /** useRecipes' refreshRecipes. */
  refresh: () => Promise<RefreshOutcome>;
}

type Answers = ReadonlyMap<string, Exclude<MissingState, 'looking'>>;

/** Only what `keep` allows; the same map when that is everything, so that nothing renders again. */
function keepAnswers(answers: Answers, keep: (id: string, state: MissingState) => boolean): Answers {
  const kept = [...answers].filter(([id, state]) => keep(id, state));
  return kept.length === answers.size ? answers : new Map(kept);
}

/**
 * Looks for planned recipes that the list does not have, by reading the list again: once for each
 * recipe that turns out to be missing, however often the plan is opened or read again.
 */
export function useMissingRecipes({ entries, recipes, shown, refresh }: UseMissingRecipesOptions) {
  const [answers, setAnswers] = useState<Answers>(new Map());
  /** The look under way; its result counts only while it is still this one. */
  const running = useRef<object | null>(null);
  const [, setDropped] = useState(0);

  // A recipe that is on the list again, and is deleted later, is newly missing then.
  useEffect(() => {
    const listed = new Set(recipes.map(({ id }) => id));
    setAnswers((current) => keepAnswers(current, (id) => !listed.has(id)));
  }, [recipes, answers]);

  useEffect(() => {
    if (!shown) setAnswers((current) => keepAnswers(current, (_id, state) => state !== 'failed'));
  }, [shown]);

  const look = (recipeIds: string[]) => {
    if (running.current || recipeIds.every((id) => answers.has(id))) return;
    const run = {};
    running.current = run;
    const listed = new Set(recipes.map(({ id }) => id));
    const missing = entries.map(({ recipeId }) => recipeId).filter((id) => !listed.has(id));
    // refreshRecipes reports its own errors and never rejects.
    void refresh().then((outcome) => {
      if (running.current !== run) return;
      running.current = null;
      if (outcome === 'dropped') {
        // Rendered again, so that the view asks again once the list is ready.
        setDropped((count) => count + 1);
        return;
      }
      const state = outcome === 'done' ? 'deleted' : 'failed';
      setAnswers((current) => new Map([...current, ...missing.map((id) => [id, state] as const)]));
    });
  };

  return {
    stateOf: (recipeId: string): MissingState => answers.get(recipeId) ?? 'looking',
    look,
    /** For the end of a session: the sample recipes have the same ids in every account. */
    reset: () => {
      running.current = null;
      setAnswers(new Map());
    },
  };
}
