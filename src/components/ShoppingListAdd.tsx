import { Plus } from 'lucide-react';
import { useRef, useState, type FormEvent } from 'react';
import type { ShoppingItem } from '../types/kitchen';
import { fieldsProblem, typedItem } from '../utils/shoppingList';

interface ShoppingListAddProps {
  /** The list holds as many items as it may. */
  full: boolean;
  onAdd: (item: ShoppingItem) => void;
}

/** One box to type an item in, such as "2 lb potatoes". Focus stays there for the next one. */
export function ShoppingListAdd({ full, onAdd }: ShoppingListAddProps) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const item = typedItem(text);
    const wrong = full ? 'The list is full. Clear the done items or delete some first.' : fieldsProblem(item);
    setProblem(wrong);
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
            setProblem(null);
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
