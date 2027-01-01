import { useMemo } from 'react';
import type { BuiltInLink, Publication } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { demoRows, type DemoRow } from '../utils/demoRows';
import { NOT_KNOWN_YET } from '../utils/demoRowText';

export type ListState = { status: 'loading' | 'ready' } | { status: 'failed'; problem: string };

interface UseDemoRowsOptions {
  recipes: readonly Recipe[];
  /** Whether `recipes` is the owner's whole list. */
  ownList: ListState;
  /** Whether the next two are known. */
  demo: ListState;
  publications: readonly Publication[];
  /** Null when the answer did not have them. */
  links: readonly BuiltInLink[] | null;
}

/** Without both lists there are no rows at all: a switch that is wrong is worse than none. */
export type DemoRowsState =
  | { status: 'loading' }
  | { status: 'failed'; problem: string }
  | { status: 'ready'; rows: readonly DemoRow[] };

/** The rows of "Manage demo", once everything they say is known. */
export function useDemoRows({ recipes, ownList, demo, publications, links }: UseDemoRowsOptions): DemoRowsState {
  const isReady = ownList.status === 'ready' && demo.status === 'ready';
  const rows = useMemo(
    () => (isReady && links ? demoRows({ recipes, publications, links }) : null),
    [isReady, recipes, publications, links]
  );
  if (ownList.status === 'failed') return ownList;
  if (demo.status === 'failed') return demo;
  if (!isReady) return { status: 'loading' };
  return rows ? { status: 'ready', rows } : { status: 'failed', problem: NOT_KNOWN_YET };
}
