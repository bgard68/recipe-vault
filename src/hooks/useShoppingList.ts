import { openShoppingList } from '../api/kitchenApi';
import type { ShoppingList } from '../types/kitchen';
import { useUserDocument, type DocumentSession, type OwnedDocument } from './useUserDocument';

/** The signed-in user's shopping list. `needed`: the list, or something that adds to it, is on screen. */
export function useShoppingList(auth: DocumentSession, needed: boolean): OwnedDocument<ShoppingList> {
  return useUserDocument(openShoppingList, auth, needed);
}
