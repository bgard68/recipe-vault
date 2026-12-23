import { useEffect, useState } from 'react';
import { getPhoto } from '../api/photosApi';
import type { Recipe } from '../types/recipe';
import { reportError } from '../utils/errors';
import { createLimiter } from '../utils/limiter';

/** Across all cards: a long list must not ask for all its pictures at once. */
const load = createLimiter(3);

/**
 * The user's own picture of a recipe; 'none' when it has none. `url` is where to show it from. An <img>
 * cannot send the sign-in, so the bytes are fetched and get an address of this page, which is given back
 * once the picture is no longer shown.
 */
export type OwnPhoto = { status: 'none' | 'loading' | 'failed'; url?: undefined } | { status: 'shown'; url: string };

/** What came of loading one picture; no `url` when it failed. */
interface LoadedPhoto {
  id: string;
  photo: string;
  url: string | null;
}

/** `near` holds the loading back until it is true: see useNearScreen. */
export function useOwnPhoto({ id, photo }: Pick<Recipe, 'id' | 'photo'>, near = true) {
  const [loaded, setLoaded] = useState<LoadedPhoto | null>(null);

  useEffect(() => {
    if (!photo || !near) return;
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | null = null;
    const show = async () => {
      try {
        const jpeg = await load(() => getPhoto({ id, photo }, signal), signal);
        if (signal.aborted) return;
        url = URL.createObjectURL(jpeg);
      } catch (err) {
        // Nobody waits for it any more, so what went wrong does not matter.
        if (signal.aborted) return;
        // The recipe shows what it would without this picture, and tries again when shown the next time.
        reportError('Load photo', err);
      }
      setLoaded({ id, photo, url });
    };
    void show();
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
      setLoaded(null);
    };
  }, [id, photo, near]);

  // During the render that follows a change of recipe or picture, `loaded` is still the last one's.
  const current = loaded?.id === id && loaded.photo === photo ? loaded : null;
  let own: OwnPhoto = { status: 'none' };
  if (photo) own = current?.url ? { status: 'shown', url: current.url } : { status: current ? 'failed' : 'loading' };

  return {
    own,
    /** The bytes came, but the browser could not show them. */
    onOwnError: () => setLoaded((shown) => shown && { ...shown, url: null }),
  };
}
