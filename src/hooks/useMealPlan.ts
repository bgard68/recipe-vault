import { openMealPlan } from '../api/kitchenApi';
import type { MealPlan } from '../types/kitchen';
import { useUserDocument, type DocumentSession, type OwnedDocument } from './useUserDocument';

/** The signed-in user's meal plan. `needed`: the plan, or a dialog that changes it, is on screen. */
export function useMealPlan(auth: DocumentSession, needed: boolean): OwnedDocument<MealPlan> {
  return useUserDocument(openMealPlan, auth, needed);
}
