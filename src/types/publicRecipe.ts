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
  /** The ID of the app's recipe in whose place the demo shows this one; missing when there is none. */
  replaces?: string;
  /** It has the app's own photo of the recipe it replaces; missing when it has not. */
  appPhoto?: true;
  /** For one that only new accounts are given: the ID of the app's recipe whose photo it has; else missing. */
  appPhotoOf?: string;
}

/** What the demo shows of the owner's: everything that is public, and the app's recipes that are turned off. */
export interface PublicDemo {
  recipes: readonly PublicRecipe[];
  hidden: readonly string[];
}

/** Where a recipe is public. */
export interface PublicationPlaces {
  inDemo: boolean;
  forNewAccounts: boolean;
}

/** What the owner chooses when making a recipe public. */
export interface PublicationChoices extends PublicationPlaces {
  /** The recipe's notes as the owner was shown them, to make them public too; null to leave them out. */
  notes: string | null;
  /** The recipe's `photo` as the owner was shown it, to make that picture public too; null for none. */
  photo: string | null;
  /** Show the app's own photo, which the recipe still has. Only for a linked recipe, and with `photo` null. */
  appPhoto?: boolean;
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
  /** It shows the app's own photo; missing when it does not. */
  appPhoto?: true;
}

/** What is known of one of the app's recipes: the owner's copy that stands for it, and whether it is off. */
export interface BuiltInLink {
  builtInId: string;
  /** The owner's copy; null without one. It can be the ID of a recipe that is gone. */
  recipeId: string | null;
  /** Turned off: the demo shows neither the app's recipe nor its copy. */
  hidden: boolean;
  /** The `photo` the copy got when the app's picture was uploaded for it: while it has that one, it is the app's. */
  copiedPhoto: string | null;
  /** The owner's recipes of the same name that are to stay beside it: not asked about again. */
  keepBoth: readonly string[];
}

/** A change of one link. What is left out stays; `recipeId: null` unlinks; `keepBoth` only adds. */
export type BuiltInChange = Pick<BuiltInLink, 'builtInId'> &
  Partial<Pick<BuiltInLink, 'recipeId' | 'hidden' | 'keepBoth'>> & { copiedPhoto?: string };

export interface PublicationList {
  publications: Publication[];
  /** How many recipes can be public at a time. */
  limit: number;
  /** How many of them new accounts can get. Missing in the answer of an older API, as the next two are. */
  newAccountsLimit?: number;
  /** How many of them can have a photo of the owner's own. */
  photosLimit?: number;
  /** Missing means not known: never that nothing is linked. */
  builtIns?: readonly BuiltInLink[];
}
