import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import type { RecipePhoto } from './useRecipePhoto';

const NOTHING_TO_PASTE = "There's no picture to paste. Copy one first.";

/** Inputs that hold no text, so there is no text to paste into them. */
const NOT_FOR_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit']);

const isTextBox = (target: EventTarget) =>
  target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !NOT_FOR_TEXT.has(target.type));

const hasFiles = (transfer: DataTransfer | null): boolean => Array.from(transfer?.types ?? []).includes('Files');

/**
 * Pasting a picture anywhere in the recipe form, and dropping one on its Photo field. `disabled` while
 * the form is saving: what is being saved must not change.
 */
export function usePhotoInput({ choose, refuse }: Pick<RecipePhoto, 'choose' | 'refuse'>, disabled: boolean) {
  const fieldRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const isOnField = (target: EventTarget | null) => target instanceof Node && Boolean(fieldRef.current?.contains(target));

  // Anywhere else in the window the browser would open a dropped file in place of the page, and the form
  // would be gone. Only files: text can still be dragged into a text box.
  useEffect(() => {
    const block = (event: globalThis.DragEvent) => {
      if (!hasFiles(event.dataTransfer) || isOnField(event.target)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', block);
    window.addEventListener('drop', block);
    return () => {
      window.removeEventListener('dragover', block);
      window.removeEventListener('drop', block);
    };
  }, []);

  const onPaste = (event: ClipboardEvent) => {
    const { clipboardData, target } = event;
    // As always, also when the program it was copied from put a picture of the text beside it.
    if (isTextBox(target) && clipboardData.getData('text/plain') !== '') return;
    const onField = isOnField(target);
    const files = Array.from(clipboardData.files);
    // On the field any file is an attempt to add a photo, and one that is no picture gets an answer.
    const picture = files.find((file) => file.type.startsWith('image/')) ?? (onField ? files[0] : undefined);
    if (picture) {
      event.preventDefault();
      if (!disabled) void choose(picture, { reveal: true });
    } else if (onField && !disabled) {
      refuse(NOTHING_TO_PASTE);
    }
  };

  /** Lets the file be dropped here, which a browser allows only when both events are cancelled. */
  const onDragOver = (event: DragEvent) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    setDragging(!disabled);
  };

  const onDragLeave = (event: DragEvent) => {
    // Also sent on the way to a button inside the field.
    if (!isOnField(event.relatedTarget)) setDragging(false);
  };

  const onDrop = (event: DragEvent) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    setDragging(false);
    const [file] = Array.from(event.dataTransfer.files);
    if (file && !disabled) void choose(file);
  };

  return {
    fieldRef,
    dragging,
    /** For the whole form. */
    onPaste,
    /** For the Photo field. */
    dropProps: { onDragEnter: onDragOver, onDragOver, onDragLeave, onDrop },
  };
}

export type PhotoInput = ReturnType<typeof usePhotoInput>;
