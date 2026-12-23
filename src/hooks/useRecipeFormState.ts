import { useCallback, useState } from 'react';
import type { Recipe } from '../types/recipe';
import type { RecipeFormFields } from '../utils/buildRecipeInput';
import { stepTexts, toIngredientRows, toStepRows } from '../utils/formRows';
import {
  changedByDraft,
  notFromDraft,
  overwrittenFieldNames,
  withoutPasted,
  type DraftFields,
} from '../utils/pastedDraft';
import { useQuickPaste } from './useQuickPaste';

/** The recipe form's single-value fields: everything but the ingredient and step lists. */
export type RecipeFormDetails = Omit<RecipeFormFields, 'ingredients' | 'steps'>;

/** Sets one single-value field; the value must have that field's type. */
export type SetRecipeFormField = <K extends keyof RecipeFormDetails>(
  key: K,
  value: RecipeFormDetails[K]
) => void;

/** The form's starting values: the recipe being edited, or the defaults for a new recipe. */
export function initialFormDetails(initial?: Recipe | null): RecipeFormDetails {
  return {
    title: initial?.title ?? '',
    description: initial?.description ?? '',
    category: initial?.category ?? 'Dinner',
    difficulty: initial?.difficulty ?? 'Medium',
    prepTime: String(initial?.prepTime ?? 10),
    cookTime: String(initial?.cookTime ?? 20),
    servings: String(initial?.servings ?? 4),
    rating: initial?.rating ?? 0,
    favorite: initial?.favorite ?? false,
    tagsInput: initial?.tags.join(', ') ?? '',
    imageUrl: initial?.imageUrl ?? '',
    sourceUrl: initial?.sourceUrl ?? '',
    notes: initial?.notes ?? '',
  };
}

/**
 * The recipe form's state, in three groups: the single-value fields as one object, the
 * ingredient rows (with the quick-paste box that adds to them) and the step rows (each row with
 * its form-only key, see formRows.ts).
 * `fields` is everything together in the shape buildRecipeInput and useUnsavedChanges take.
 */
export function useRecipeFormState(initial?: Recipe | null) {
  const [details, setDetails] = useState(() => initialFormDetails(initial));
  const [ingredients, setIngredients] = useState(() => toIngredientRows(initial?.ingredients ?? []));
  const quickPaste = useQuickPaste({ ingredients, setIngredients });
  const [steps, setSteps] = useState(() => toStepRows(initial?.steps ?? []));

  const setField: SetRecipeFormField = useCallback((key, value) => {
    setDetails((prev) => ({ ...prev, [key]: value }));
  }, []);

  const fields: RecipeFormFields = { ...details, ingredients, steps: stepTexts(steps) };
  const [opened] = useState(fields);
  // What the last paste put into the form; the next one replaces it as a whole.
  const [pasted, setPasted] = useState<DraftFields>({});

  /** What the user entered: not the last paste, but with the lines still in the quick-paste box. */
  const entered = (): RecipeFormFields => {
    const own = withoutPasted(fields, pasted, opened);
    return { ...own, ingredients: [...own.ingredients, ...quickPaste.rows()] };
  };

  /** Which entered fields filling in this draft would replace, by name, to ask about first. */
  const overwrittenBy = (draft: DraftFields) => overwrittenFieldNames(draft, entered(), opened);

  /** What the form would show beside this draft without it coming from the recipe, by name. */
  const notFrom = (draft: DraftFields) => notFromDraft(draft, entered(), opened);

  /**
   * Puts the draft into the form in place of the last paste, and leaves everything the user
   * entered in other fields alone. A list that changes gets new rows. A draft with ingredients
   * also replaces the lines in the quick-paste box, which Save would otherwise add to them.
   */
  const fillFields = (draft: DraftFields) => {
    const own = withoutPasted(fields, pasted, opened);
    const { ingredients: newIngredients, steps: newSteps, ...newDetails } = { ...own, ...draft };
    setDetails(newDetails);
    if (newIngredients !== fields.ingredients) setIngredients(toIngredientRows(newIngredients));
    if (newSteps !== fields.steps) setSteps(toStepRows(newSteps));
    if (draft.ingredients) quickPaste.close();
    setPasted(changedByDraft(draft, own));
  };

  return {
    details,
    setField,
    ingredients,
    setIngredients,
    quickPaste,
    steps,
    setSteps,
    fields,
    overwrittenBy,
    notFrom,
    fillFields,
  };
}
