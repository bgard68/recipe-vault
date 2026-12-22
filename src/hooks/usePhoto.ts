import { useState } from 'react';

/**
 * Whether to show a recipe's photo: not without a link, nor once the link has failed to load. A
 * changed link is tried again. Give the <img> the link as its `key`, so that a late failure of the
 * old link's image is not taken for the new one's.
 */
export function usePhoto(url: string | undefined) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  // Forgotten during the render, not in an effect, so a new link never flashes the no-photo look.
  if (failedUrl !== null && failedUrl !== url) setFailedUrl(null);
  return {
    showPhoto: Boolean(url) && failedUrl !== url,
    onPhotoError: () => setFailedUrl(url ?? null),
  };
}
