import { ImagePlus } from 'lucide-react';
import { useEffect, useId, useRef, type ChangeEvent } from 'react';
import type { PhotoInput } from '../hooks/usePhotoInput';
import type { RecipePhoto } from '../hooks/useRecipePhoto';
import '../photoField.css';

interface RecipePhotoFieldProps {
  photo: RecipePhoto;
  input: PhotoInput;
  /** The words on the form's Save button. */
  saveLabel: string;
  /** The form is saving. */
  disabled: boolean;
}

/**
 * Only these three, so that an iPhone hands over a JPEG in place of its own HEIC, which few browsers can
 * open. What is chosen is checked all the same (shrinkPhoto).
 */
const PICTURE_TYPES = 'image/jpeg,image/png,image/webp';

/** The recipe form's Photo field: choosing, pasting or dropping a picture of the user's own, and removing it. */
export function RecipePhotoField({ photo, input, saveLabel, disabled }: RecipePhotoFieldProps) {
  const { hasPhoto, previewUrl, preparing, error, reveals } = photo;
  const removesStored = photo.change?.kind === 'remove';
  const { fieldRef, dragging, dropProps } = input;
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  // One button with two names: it stays the same element, and so keeps the focus it has or gets.
  const chooseRef = useRef<HTMLButtonElement>(null);

  // Where the picture was pasted, focus stays.
  useEffect(() => {
    if (reveals > 0) fieldRef.current?.scrollIntoView({ block: 'nearest' });
  }, [reveals, fieldRef]);

  const onFileChosen = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Or choosing the same file again, after it was removed, would be no change.
    event.target.value = '';
    if (!file) return;
    chooseRef.current?.focus();
    void photo.choose(file);
  };

  const remove = () => {
    photo.remove();
    chooseRef.current?.focus();
  };

  return (
    <div
      ref={fieldRef}
      className={`field span-2 photo-field${dragging ? ' is-dragging' : ''}`}
      role="group"
      aria-labelledby={`${id}-label`}
      {...dropProps}
    >
      <span id={`${id}-label`}>Photo (optional)</span>
      <div className="photo-field-content">
        {hasPhoto && (
          <div className="photo-preview">
            {previewUrl && <img src={previewUrl} alt="Your photo" onError={photo.onPreviewError} />}
            {photo.previewFailed && <p className="muted-copy">Your photo can&apos;t be shown right now.</p>}
          </div>
        )}
        <div className="photo-field-controls">
          <div className="photo-field-buttons">
            <button
              ref={chooseRef}
              type="button"
              className="btn btn-secondary"
              aria-describedby={error ? `${id}-error ${id}-help` : `${id}-help`}
              disabled={disabled}
              onClick={() => fileRef.current?.click()}
            >
              <ImagePlus size={16} aria-hidden="true" /> {hasPhoto ? 'Change photo' : 'Choose a photo'}
            </button>
            {hasPhoto && (
              <button type="button" className="btn btn-ghost" disabled={disabled} onClick={remove}>
                Remove photo
              </button>
            )}
          </div>
          {error && (
            <div id={`${id}-error`} className="form-error" role="alert">
              {error}
            </div>
          )}
          {/* One line at a time: this one, or that the photo is being prepared. */}
          <p id={`${id}-help`} className="muted-copy" hidden={preparing}>
            {hasPhoto && `Saved when you press ${saveLabel}.`}
            {removesStored && `Removed when you press ${saveLabel}.`}
            {!hasPhoto && !removesStored && (
              <>
                <span className="photo-help-mouse">
                  Or copy a picture and paste it here (Ctrl+V), or drop it here.
                </span>
                <span className="photo-help-touch">Pick one from your phone, or take one now.</span>
              </>
            )}
          </p>
          {/* Always in the page: a live region added together with its text may not be announced. These two
              are what role="status" stands for; the form's one status is the result of a pasted recipe.
              What is done can be seen, so that is only said. */}
          <p aria-live="polite" aria-atomic="true" className={preparing ? 'muted-copy' : 'sr-only'}>
            {photo.status}
          </p>
        </div>
      </div>
      {/* The button opens it. Hidden, so that it is not a second control for the same thing. */}
      <input ref={fileRef} type="file" name="photoFile" accept={PICTURE_TYPES} hidden onChange={onFileChosen} />
    </div>
  );
}
