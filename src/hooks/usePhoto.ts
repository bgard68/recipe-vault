import { useState, useSyncExternalStore } from 'react';
import { publicPhotoOf, subscribeToPublicRecipes } from '../api/publicRecipesStore';
import { canonicalSampleId } from '../api/sampleRestore';
import { DEMO_RECIPES } from '../data/demoRecipes';
import { SAMPLE_PHOTOS } from '../data/samplePhotos';
import type { Recipe } from '../types/recipe';
import { useOwnPhoto } from './useOwnPhoto';

type PhotoFields = Pick<Recipe, 'id' | 'title' | 'imageUrl' | 'photo'>;

/** The app's own photo of a sample recipe, until the sample is renamed: it may then be another dish. */
function samplePhoto({ id, title }: PhotoFields): string | undefined {
  const sampleId = canonicalSampleId(id);
  const sample = DEMO_RECIPES.find((s) => s.id === sampleId);
  return sample?.title === title ? SAMPLE_PHOTOS[sampleId] : undefined;
}

/**
 * The address of the photo to show for a recipe: the user's own picture, else its link, else the app's
 * photo of a sample or the photo of a public recipe. None without any, nor once the link has failed to
 * load. A changed link is tried again. Give the <img> the address as its `key`, so that a late failure of
 * the old link's image is not taken for the new one's.
 *
 * While the own picture loads there is none either, not the link meanwhile: that would ask another site
 * for a photo that nobody gets to see. `near` holds back the two that the API sends: the own
 * picture (useOwnPhoto) and a public recipe's.
 */
export function usePhoto(recipe: PhotoFields, near = true) {
  const { own, onOwnError } = useOwnPhoto(recipe, near);
  const publicPhoto = useSyncExternalStore(subscribeToPublicRecipes, () => publicPhotoOf(recipe.id, recipe.title));
  const url = recipe.imageUrl || samplePhoto(recipe) || (near ? publicPhoto : undefined);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // Forgotten during the render, not in an effect, so a new link never flashes the no-photo look.
  if (failedUrl !== null && failedUrl !== url) setFailedUrl(null);
  /** The user's own picture could not be shown: what `photo` is then is not what they expect to see. */
  const ownPhotoFailed = own.status === 'failed';
  if (own.status === 'loading') return { photo: undefined, onPhotoError: onOwnError, ownPhotoFailed };
  if (own.status === 'shown') return { photo: own.url, onPhotoError: onOwnError, ownPhotoFailed };
  return {
    photo: failedUrl === url ? undefined : url,
    onPhotoError: () => setFailedUrl(url ?? null),
    ownPhotoFailed,
  };
}
