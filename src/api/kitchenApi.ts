// The meal plan and the shopping list as useUserDocument stores them: over HTTP (kitchenHttp.ts)
// or in this browser (kitchenLocal.ts), picked by the session's storage mode.
import type { MealPlan, ShoppingList } from '../types/kitchen';
import type { StorageMode } from '../types/recipe';
import { MEAL_PLAN, SHOPPING_LIST, type DocumentKind } from '../utils/kitchenSanitize';
import {
  httpLoadDocument,
  httpSaveDocument,
  type DocumentRequestOptions,
  type KitchenPath,
  type SaveDocumentOptions,
  type StoredDocument,
} from './kitchenHttp';
import { kitchenStorageKey, localForgetDocument, localLoadDocument, localSaveDocument } from './kitchenLocal';

export { replaceKitchenDependenciesForTests } from './kitchenHttp';
export type { StoredDocument };

/** One user's document in its store. */
export interface DocumentApi<T> {
  kind: DocumentKind<T>;
  load: (options: DocumentRequestOptions) => Promise<StoredDocument<T>>;
  /** Rejects with a 412 ApiError when the stored version is no longer `etag`. */
  save: (value: T, etag: string, options: SaveDocumentOptions) => Promise<StoredDocument<T>>;
  /** Removes what this browser stores; the API's copy goes with "Delete My Data", when chosen there. */
  forget: () => void;
}

/** Opens the document of this user. The user id only picks the key in this browser's storage. */
export type OpenDocument<T> = (mode: StorageMode, userId: string) => DocumentApi<T>;

function opener<T>(name: 'meal-plan' | 'shopping-list', kind: DocumentKind<T>): OpenDocument<T> {
  const path: KitchenPath = `/api/${name}`;
  return (mode, userId) => {
    if (mode !== 'browser-local') {
      return {
        kind,
        load: (options) => httpLoadDocument(path, kind, options),
        save: (value, etag, options) => httpSaveDocument(path, kind, value, etag, options),
        forget: () => undefined,
      };
    }
    const key = kitchenStorageKey(name, userId);
    // Async, so a localStorage failure (full or blocked) is a rejection like any API failure.
    return {
      kind,
      load: async () => localLoadDocument(key, kind),
      save: async (value, etag, { onSend, unknown }) => {
        const saved = localSaveDocument(key, kind, value, etag, unknown);
        // Stored by now, so closing the page cannot stop it.
        onSend?.(true);
        return saved;
      },
      forget: () => localForgetDocument(key),
    };
  };
}

export const openMealPlan: OpenDocument<MealPlan> = opener('meal-plan', MEAL_PLAN);
export const openShoppingList: OpenDocument<ShoppingList> = opener('shopping-list', SHOPPING_LIST);
