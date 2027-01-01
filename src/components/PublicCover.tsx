import { useRef, useState, type ReactNode } from 'react';
import { publicPhotoUrl } from '../api/publicRecipesApi';
import { useNearScreen } from '../hooks/useNearScreen';
import type { Recipe } from '../types/recipe';
import { RecipeCover } from './RecipeCover';

interface PublicCoverProps {
  category: Recipe['category'];
  /** A Publication's `photo`. */
  photo: string | null;
  className: string;
  children?: ReactNode;
}

/** The photo of a public recipe as visitors see it: the public one, not the owner's own. Asked for near the screen. */
export function PublicCover({ category, photo, className, children }: PublicCoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const near = useNearScreen(ref);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <RecipeCover
      ref={ref}
      category={category}
      photo={photo !== null && near && failed !== photo ? publicPhotoUrl(photo) : undefined}
      onPhotoError={() => setFailed(photo)}
      className={className}
    >
      {children}
    </RecipeCover>
  );
}
