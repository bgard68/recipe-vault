import { useRef, type ReactNode } from 'react';
import { useNearScreen } from '../hooks/useNearScreen';
import { usePhoto } from '../hooks/usePhoto';
import type { Recipe } from '../types/recipe';
import { RecipeCover } from './RecipeCover';

interface ManageRowProps {
  recipe: Recipe;
  /** Under the title. */
  note?: ReactNode;
  /** What stands at the end: a button, or what is so already. */
  children: ReactNode;
}

/** One recipe in a list of "Manage demo". Its own photo is asked for near the screen only, as in the recipe list. */
export function ManageRow({ recipe, note, children }: ManageRowProps) {
  const coverRef = useRef<HTMLDivElement>(null);
  const { photo, onPhotoError } = usePhoto(recipe, useNearScreen(coverRef));
  return (
    <li className="md-row" tabIndex={-1}>
      <RecipeCover
        ref={coverRef}
        category={recipe.category}
        photo={photo}
        onPhotoError={onPhotoError}
        className="md-thumb"
      />
      <div className="md-about">
        <h4>{recipe.title}</h4>
        {note && <p className="md-place">{note}</p>}
      </div>
      {children}
    </li>
  );
}
