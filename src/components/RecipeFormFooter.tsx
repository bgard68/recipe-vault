import '../recipeFormFooter.css';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';

interface RecipeFormFooterProps {
  saveLabel: string;
  /** Which button's save runs; null when none does. */
  saving: 'save' | 'demo' | null;
  /** Nothing can be saved yet: a photo is being made ready. */
  waits: boolean;
  /** The demo shows the recipe, so it can be updated with the same press. */
  inDemo: boolean;
  onCancel: () => void;
  onSaveAndUpdateDemo: () => void;
}

/**
 * The form's bottom bar. Save is its only submit button, so that Enter in a field never changes what
 * everybody sees in the demo.
 */
export function RecipeFormFooter(props: RecipeFormFooterProps) {
  const { saveLabel, saving, waits, inDemo, onCancel, onSaveAndUpdateDemo } = props;
  const disabled = saving !== null || waits;
  return (
    <div className={`modal-footer${inDemo ? ' demo-form-footer' : ''}`}>
      {inDemo && <p className="demo-form-note">This recipe is in the demo.</p>}
      <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={saving !== null}>
        Cancel
      </button>
      <button type="submit" className={`btn ${inDemo ? 'btn-secondary' : 'btn-primary'}`} disabled={disabled}>
        {saving === 'save' ? 'Saving...' : saveLabel}
      </button>
      {inDemo && (
        <button
          type="button"
          className="btn btn-primary demo-form-update"
          disabled={disabled}
          onKeyDown={ignoreHeldEnter}
          onClick={onSaveAndUpdateDemo}
        >
          {saving === 'demo' ? 'Saving...' : 'Save and Update Demo'}
        </button>
      )}
    </div>
  );
}
