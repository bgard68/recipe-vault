import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { ShoppingItem } from '../types/kitchen';
import type { LineNews } from '../utils/openEdits';
import { fieldsProblem, type ItemFields } from '../utils/shoppingList';
import { itemText } from '../utils/shoppingText';

interface ShoppingListEditFormProps {
  item: ShoppingItem;
  /** What another device did to the line meanwhile. Saving keeps it, and brings back a deleted one. */
  news: LineNews | null;
  /** Only the fields the user changed, so a change made elsewhere to another field is kept. */
  onSave: (changes: Partial<ItemFields>) => void;
  onCancel: () => void;
}

const FIELDS = ['amount', 'unit', 'item'] as const;
const LABELS = { amount: 'Amount', unit: 'Unit', item: 'Item' };
/** Fields without a problem, to check one of the user's at a time. */
const FINE: ItemFields = { amount: '', unit: '', item: 'x' };
const NEWS: Record<LineNews, string> = {
  checked: 'This item was checked off elsewhere.',
  unchecked: 'This item was unchecked elsewhere.',
  // Not "elsewhere": deleting all data on this device does it too.
  deleted: 'This item was deleted. Save adds it again.',
};

/** One line's amount, unit and item. Enter saves, Escape cancels. */
export function ShoppingListEditForm({ item, news, onSave, onCancel }: ShoppingListEditFormProps) {
  const [before] = useState<ItemFields>({ amount: item.amount, unit: item.unit, item: item.item });
  const [fields, setFields] = useState(before);
  const [problem, setProblem] = useState<{ field: keyof ItemFields; text: string } | null>(null);
  const itemRef = useRef<HTMLInputElement>(null);
  const problemId = `shopping-edit-problem-${item.id}`;

  useLayoutEffect(() => itemRef.current?.focus(), []);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const changes: Partial<ItemFields> = {};
    for (const field of FIELDS) {
      const typed = fields[field].trim();
      const wrong = fieldsProblem({ ...FINE, [field]: typed });
      if (wrong) {
        setProblem({ field, text: wrong });
        e.currentTarget.querySelector<HTMLInputElement>(`[name="shopping-${field}"]`)?.focus();
        return;
      }
      // A space alone is no change: a new amount replaces all the lines of the row.
      if (typed !== before[field].trim()) changes[field] = typed;
    }
    onSave(changes);
  };

  return (
    <form
      className="shopping-edit"
      aria-label={`Edit ${itemText({ ...before, sources: item.sources })}`}
      onSubmit={submit}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onCancel();
      }}
      noValidate
    >
      {/* Always in the form, or a screen reader may miss its text. */}
      <p className="shopping-edit-news no-print" role="status">
        {news && NEWS[news]}
      </p>
      {FIELDS.map((field) => (
        <label key={field} className={`field shopping-edit-${field}`}>
          <span>{LABELS[field]}</span>
          <input
            ref={field === 'item' ? itemRef : undefined}
            name={`shopping-${field}`}
            type="text"
            autoComplete="off"
            value={fields[field]}
            onChange={(e) => setFields({ ...fields, [field]: e.target.value })}
            aria-invalid={problem?.field === field}
            aria-describedby={problem?.field === field ? problemId : undefined}
          />
        </label>
      ))}
      {problem && (
        <div id={problemId} className="form-error" role="alert">
          {problem.text}
        </div>
      )}
      <div className="shopping-edit-buttons">
        <button type="submit" className="btn btn-primary">
          Save
        </button>
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
