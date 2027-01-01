import { useEffect, useRef } from 'react';
import type { Recipe } from '../types/recipe';
import type { CopiedBuiltIn } from './useAddBuiltIns';

interface UseCopiedPhotosOptions {
  /** While the copies and their photos are being sent. */
  adding: boolean;
  onCopies?: (copies: readonly CopiedBuiltIn[]) => void;
}

/**
 * Notes which copies were given the app's own photo, and tells it once all are sent. Only what the API
 * answers to such an upload counts: any other photo that turns up on a copy meanwhile is the owner's.
 */
export function useCopiedPhotos({ adding, onCopies }: UseCopiedPhotosOptions) {
  /** The app's recipe that each copy is of, by the ID of the copy. */
  const builtInOf = useRef<ReadonlyMap<string, string>>(new Map());
  const given = useRef<CopiedBuiltIn[]>([]);

  // After every render, because a ref tells nobody that it changed: each upload also changes the list.
  useEffect(() => {
    if (adding || given.current.length === 0) return;
    const copies = given.current;
    given.current = [];
    onCopies?.(copies);
  });

  return {
    /** Before the photos of these copies are sent. */
    expect: (copies: ReadonlyMap<string, string>) => {
      builtInOf.current = copies;
    },
    /** With the recipe as the API answered the upload. */
    uploaded: ({ id, photo }: Recipe) => {
      const builtInId = builtInOf.current.get(id);
      if (builtInId !== undefined && photo) given.current.push({ builtInId, recipeId: id, copiedPhoto: photo });
    },
    /** For the end of a session: nothing of it may reach the next person. */
    forget: () => {
      builtInOf.current = new Map();
      given.current = [];
    },
  };
}
