import { Plus, Trash2 } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { REMOVE_BUTTON, useRemoveRowFocus } from '../hooks/useRemoveRowFocus';
import { stepRow, type StepRow } from '../utils/formRows';
import { ignoreHeldEnter } from '../utils/ignoreHeldEnter';

interface StepsEditorProps {
  steps: StepRow[];
  setSteps: Dispatch<SetStateAction<StepRow[]>>;
}

/** The recipe form's numbered direction steps, with add and remove. */
export function StepsEditor({ steps, setSteps }: StepsEditorProps) {
  const { listRef, addRef, rowRemoved } = useRemoveRowFocus();

  const removeStep = (rowKey: string, index: number) => {
    setSteps((prev) => (prev.length > 1 ? prev.filter((s) => s.rowKey !== rowKey) : [stepRow()]));
    rowRemoved(index, steps.length);
  };

  return (
    <section className="form-section">
      <h3>Directions</h3>
      <div ref={listRef} className="dynamic-list">
        {steps.map((step, index) => (
          <div key={step.rowKey} className="step-edit-row">
            <span className="step-edit-num">{index + 1}</span>
            <textarea
              name="step"
              rows={2}
              aria-label={`Step ${index + 1}`}
              placeholder={`Step ${index + 1}...`}
              value={step.text}
              onChange={(e) =>
                setSteps((prev) =>
                  prev.map((s) => (s.rowKey === step.rowKey ? { ...s, text: e.target.value } : s))
                )
              }
            />
            <button
              type="button"
              className="icon-btn"
              aria-label={`Remove step ${index + 1}`}
              {...REMOVE_BUTTON}
              onKeyDown={ignoreHeldEnter}
              onClick={() => removeStep(step.rowKey, index)}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>
      <button
        ref={addRef}
        type="button"
        className="btn btn-ghost small"
        onKeyDown={ignoreHeldEnter}
        onClick={() => setSteps((prev) => [...prev, stepRow()])}
      >
        <Plus size={15} /> Add step
      </button>
    </section>
  );
}
