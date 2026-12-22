import { Plus, Trash2 } from 'lucide-react';
import type { Dispatch, SetStateAction } from 'react';
import { stepRow, type StepRow } from '../utils/formRows';

interface StepsEditorProps {
  steps: StepRow[];
  setSteps: Dispatch<SetStateAction<StepRow[]>>;
}

/** The recipe form's numbered direction steps, with add and remove. */
export function StepsEditor({ steps, setSteps }: StepsEditorProps) {
  return (
    <section className="form-section">
      <h3>Directions</h3>
      <div className="dynamic-list">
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
              onClick={() =>
                setSteps((prev) =>
                  prev.length > 1 ? prev.filter((s) => s.rowKey !== step.rowKey) : [stepRow()]
                )
              }
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        className="btn btn-ghost small"
        onClick={() => setSteps((prev) => [...prev, stepRow()])}
      >
        <Plus size={15} /> Add step
      </button>
    </section>
  );
}
