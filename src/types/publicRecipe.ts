import type { SharedRecipe } from './kitchen';

/** A recipe that the site's owner made public, as anyone can read it. */
export interface PublicRecipe extends Omit<SharedRecipe, 'imageUrl'> {
  /** 'seed-pub-' and 16 hex characters. A copy in the demo or in an account has the same id. */
  id: string;
  /** False for one that only new accounts are given. */
  inDemo: boolean;
  notes: string;
  /** Names its public photo (publicPhotoUrl); missing without one. */
  photo?: string;
}

/** What the owner chooses when making a recipe public. */
export interface PublicationChoices {
  inDemo: boolean;
  forNewAccounts: boolean;
  /** The recipe's notes as the owner was shown them, to make them public too; null to leave them out. */
  notes: string | null;
  /** The recipe's `photo` as the owner was shown it, to make that picture public too; null for none. */
  photo: string | null;
}

/** One of the owner's recipes that is public now, as only the owner can read it. */
export interface Publication {
  /** The owner's own recipe. */
  recipeId: string;
  publicId: string;
  title: string;
  inDemo: boolean;
  forNewAccounts: boolean;
  includesNotes: boolean;
  photo: string | null;
  publishedAt: string;
  /** The owner's recipe is not the same as the public one any more. */
  changed: boolean;
  /** The notes, or the photo, that updating would make public are not the public ones: show them first. */
  notesChanged: boolean;
  photoChanged: boolean;
}

export interface PublicationList {
  publications: Publication[];
  /** How many recipes can be public at a time. */
  limit: number;
}
