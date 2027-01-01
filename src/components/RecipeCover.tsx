import type { RefObject } from 'react';
import type { Recipe } from '../types/recipe';
import '../recipeTypePhotos.css';

interface RecipeCoverProps {
  ref?: RefObject<HTMLDivElement | null>;
  /** Whose photo stands in without `photo`. */
  category: Recipe['category'];
  photo: string | undefined;
  onPhotoError: () => void;
  className: string;
  children?: React.ReactNode;
}

/** The photo of a recipe beside its title, which says all there is to say: so the photo itself says nothing. */
export function RecipeCover({ ref, category, photo, onPhotoError, className, children }: RecipeCoverProps) {
  return (
    <div ref={ref} className={`${className} cover-${category.toLowerCase()}`}>
      {photo ? (
        <img key={photo} src={photo} alt="" className="recipe-cover-img" loading="lazy" onError={onPhotoError} />
      ) : (
        <div className="recipe-cover-art" />
      )}
      {children}
    </div>
  );
}
