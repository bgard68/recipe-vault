import { Plus } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import { KITCHEN_LIMITS, type ShoppingItem } from '../types/kitchen';
import { LIST_FULL_MESSAGE } from '../utils/sharedMessages';
import { fieldsProblem, typedItem } from '../utils/shoppingList';

interface ShoppingListAddProps {
  /** How many items the list holds. */
  count: number;
  onAdd: (item: ShoppingItem) => void;
}

/** One box to type an item in, such as "2 lb potatoes". Focus stays there for the next one. */
export function ShoppingListAdd({ count, onAdd }: ShoppingListAddProps) {
  const [text, setText] = useState('');
  const [refused, setRefused] = useState<{ why: string; count: number } | null>(null);
  // Once the list has changed, as by Clear all, it is about something that is over.
  if (refused && refused.count !== count) setRefused(null);
  const problem = refused?.count === count ? refused.why : null;
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const item = typedItem(text);
    const full = count >= KITCHEN_LIMITS.shoppingItems;
    const wrong = full ? LIST_FULL_MESSAGE : fieldsProblem(item);
    setRefused(wrong ? { why: wrong, count } : null);
    inputRef.current?.focus();
    if (wrong) return;
    onAdd(item);
    setText('');
  };

  return (
    <form className="shopping-add no-print" onSubmit={submit} noValidate>
      <label htmlFor="shopping-add-input">Add an item</label>
      <div className="shopping-add-row">
        <input
          ref={inputRef}
          id="shopping-add-input"
          name="shoppingItem"
          type="text"
          autoComplete="off"
          enterKeyHint="done"
          placeholder="2 lb potatoes"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setRefused(null);
          }}
          aria-invalid={problem !== null}
          aria-describedby={problem ? 'shopping-add-problem' : undefined}
        />
        <button type="submit" className="btn btn-primary">
          <Plus size={18} aria-hidden="true" /> Add
        </button>
      </div>
      {problem && (
        <div id="shopping-add-problem" className="form-error" role="alert">
          {problem}
        </div>
      )}
    </form>
  );
}
