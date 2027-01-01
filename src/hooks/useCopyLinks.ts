import { useEffect, useRef, useState } from 'react';
import { captureApiSession } from '../api/authSessionStore';
import type { Recipe } from '../types/recipe';
import { mayLink, samplesToLink } from '../utils/builtInRecipes';
import { copiesNotLinkedText } from '../utils/demoActionText';
import { linkChange } from '../utils/demoLinks';
import { reportError } from '../utils/errors';
import type { CopiedBuiltIn } from './useAddBuiltIns';
import type { Publications } from './usePublications';

interface UseCopyLinksOptions {
  recipes: readonly Recipe[];
  /** False while it is not known which recipes the owner has. */
  ownListReady: boolean;
  publications: Publications;
  notify: (text: string) => void;
}

/** One change for each of the app's recipes: a later one adds to those before it. */
function mergeCopies(copies: readonly CopiedBuiltIn[]): CopiedBuiltIn[] {
  const byId = new Map<string, CopiedBuiltIn>();
  for (const copy of copies) {
    const before = byId.get(copy.builtInId);
    byId.set(copy.builtInId, before?.recipeId === copy.recipeId ? { ...before, ...copy } : copy);
  }
  return [...byId.values()];
}

/**
 * Has each new copy stand for the app's recipe, and each sample that the account was given, which its ID
 * tells. Neither is a question to the owner, and neither changes what a visitor sees. They wait while an
 * action of the owner's runs, and while it is not known what is linked; an action waits for them too.
 */
export function useCopyLinks({ recipes, ownListReady, publications, notify }: UseCopyLinksOptions) {
  const [waiting, setWaiting] = useState<readonly CopiedBuiltIn[]>([]);
  /** Samples are tried once for each time the page is opened. */
  const tried = useRef(new Set<string>());
  const { builtIns, busy, linking, requests } = publications;

  useEffect(() => {
    if (!builtIns) {
      tried.current.clear();
      return;
    }
    if (!ownListReady || busy || linking) return;
    const copies = mergeCopies(waiting).filter(
      (copy) => recipes.some(({ id }) => id === copy.recipeId) && mayLink(recipes, builtIns, copy)
    );
    const copied = new Set(copies.map(({ builtInId }) => builtInId));
    const samples = samplesToLink(recipes, builtIns).filter((id) => !tried.current.has(id) && !copied.has(id));
    if (waiting.length > 0) setWaiting([]);
    if (copies.length === 0 && samples.length === 0) return;
    for (const id of samples) tried.current.add(id);

    const known = { builtIns, publications: publications.publications };
    const changes = [
      ...copies.map((copy) => ({ ...copy, ...linkChange(copy, known) })),
      ...samples.map((id) => linkChange({ builtInId: id, recipeId: id }, known)),
    ];
    const isCurrent = captureApiSession();
    let began = false;
    const link = async () => {
      await requests.linkByItself(async (run) => {
        began = true;
        try {
          await requests.sendLinks(changes, run);
        } catch (err) {
          if (!run.isCurrent()) return;
          reportError('Link the copies of built-in recipes', err);
          // The samples were nobody's wish: they are tried again when the page is opened again.
          if (copies.length > 0) notify(copiesNotLinkedText(err));
        }
      });
      if (began || !isCurrent()) return;
      // Another action was a moment earlier.
      for (const id of samples) tried.current.delete(id);
      setWaiting((now) => [...copies, ...now]);
    };
    void link();
  });

  return {
    add: (copies: readonly CopiedBuiltIn[]) => setWaiting((now) => [...now, ...copies]),
    /** For the end of a session, and after all recipes were deleted. */
    reset: () => {
      setWaiting([]);
      tried.current.clear();
    },
  };
}
