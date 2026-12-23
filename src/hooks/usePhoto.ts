import { useState } from 'react';
import { canonicalSampleId } from '../api/sampleRestore';
import { SAMPLE_PHOTOS } from '../data/samplePhotos';
import { INITIAL_RECIPES } from '../data/seedRecipes';
import type { Recipe } from '../types/recipe';

type PhotoFields = Pick<Recipe, 'id' | 'title' | 'imageUrl'>;

/** The app's own photo of a sample recipe, until the sample is renamed: it may then be another dish. */
function samplePhoto({ id, title }: PhotoFields): string | undefined {
  const sampleId = canonicalSampleId(id);
  const sample = INITIAL_RECIPES.find((s) => s.id === sampleId);
  return sample?.title === title ? SAMPLE_PHOTOS[sampleId] : undefined;
}

/**
 * The address of the photo to show for a recipe: its own link, else the app's photo of a sample. None
 * without either, nor once the photo has failed to load. A changed link is tried again. Give the <img>
 * the address as its `key`, so that a late failure of the old link's image is not taken for the new
 * one's.
 */
export function usePhoto(recipe: PhotoFields) {
  const url = recipe.imageUrl || samplePhoto(recipe);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // Forgotten during the render, not in an effect, so a new link never flashes the no-photo look.
  if (failedUrl !== null && failedUrl !== url) setFailedUrl(null);
  return {
    photo: failedUrl === url ? undefined : url,
    onPhotoError: () => setFailedUrl(url ?? null),
  };
}
