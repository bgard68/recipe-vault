import { useState, useSyncExternalStore, type SetStateAction } from 'react';
import { CookingMemory, tickedRows, type CookingPart } from '../utils/cookingMemory';
import { useSessionEnd } from './useSessionEnd';

/** The signed-in user's cooking progress, forgotten when their session ends, however it ends. */
export function useCookingMemory(userId: string | undefined): CookingMemory {
  const [memory] = useState(() => new CookingMemory());
  useSessionEnd(userId, memory.forgetAll);
  return memory;
}

/** The given memory, or one that lasts as long as the component. */
function useMemoryOrOwn(memory: CookingMemory | undefined): CookingMemory {
  const [own] = useState(() => new CookingMemory());
  return memory ?? own;
}

interface CookedRecipe {
  id: string;
  /** The servings the recipe was written for. */
  servings: number;
}

/** The servings chosen for a recipe: its own until the user chooses, and again after those change. */
export function useChosenServings(recipe: CookedRecipe, givenMemory?: CookingMemory) {
  const memory = useMemoryOrOwn(givenMemory);
  const read = () => memory.progressOf(recipe.id, recipe.servings)?.servings ?? recipe.servings;
  const servings = useSyncExternalStore(memory.subscribe, read);
  const setServings = (next: SetStateAction<number>) =>
    memory.setServings(recipe.id, recipe.servings, typeof next === 'function' ? next(read()) : next);
  return [servings, setServings] as const;
}

/** The ticks of one of a recipe's lists. `rows` is the text of each row, all that identifies it. */
export function useTicks(part: CookingPart, recipe: CookedRecipe, rows: readonly string[], givenMemory?: CookingMemory) {
  const memory = useMemoryOrOwn(givenMemory);
  const read = () => memory.progressOf(recipe.id, recipe.servings)?.[part];
  const ticked = tickedRows(useSyncExternalStore(memory.subscribe, read), rows);
  const save = (next: ReadonlySet<number>) =>
    memory.setTicks(recipe.id, recipe.servings, part, { rows, ticked: next });

  const toggle = (index: number) => {
    const next = new Set(tickedRows(read(), rows));
    if (!next.delete(index)) next.add(index);
    save(next);
  };
  return { ticked, toggle, clear: () => save(new Set()) };
}
