import { BookOpen, Copy, Printer, RotateCw, ShoppingCart } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ShoppingList, UserDocument } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { reportError } from '../utils/errors';
import { makeId } from '../utils/format';
import type { ShoppingAddition } from '../utils/mealPlan';
import { newsOf, placeOf, rowsWithEdits, type OpenEdit, type ShownRow } from '../utils/openEdits';
import {
  addItem,
  editRow,
  listAsText,
  removeCheckedItems,
  removeItems,
  setChecked,
  shoppingRows,
  type ItemFields,
} from '../utils/shoppingList';
import { itemText } from '../utils/shoppingText';
import '../shoppingList.css';
import { ShoppingListAdd } from './ShoppingListAdd';
import { ShoppingListClearDialog } from './ShoppingListClearDialog';
import { ShoppingListLine } from './ShoppingListLine';
import { ShoppingRecipePicker } from './ShoppingRecipePicker';

interface ShoppingListViewProps {
  list: UserDocument<ShoppingList>;
  /** The user's recipes, for "Add from recipes". */
  recipes: Recipe[];
  /** False while the recipes are loading or failed to load. */
  recipesReady: boolean;
  /** Puts the recipes' ingredients on the list, and tells the user what was added. */
  onAddRecipes: (additions: ShoppingAddition[]) => void;
  notify: (message: string) => void;
}

const plural = (count: number) => `${count} item${count === 1 ? '' : 's'}`;

/**
 * Checking or removing a line takes the focused control off the page. Focus then goes to the line
 * that took its place, or to the page's heading, so a keyboard user is not sent back to the top.
 */
function useFocusAfterRemoval() {
  const rootRef = useRef<HTMLElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const nextKey = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (nextKey.current === null) return;
    const wanted = nextKey.current;
    nextKey.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const boxes = rootRef.current?.querySelectorAll<HTMLInputElement>('input[data-line]') ?? [];
    const next = [...boxes].find((box) => box.dataset.line === wanted);
    (next ?? headingRef.current)?.focus();
    // On every render: a change that leaves the list as it was must not move focus later.
  });

  /** Call before a change that takes `row` out of `group`; without them, the heading is next. */
  const leaving = (group: ShownRow[] = [], row?: ShownRow) => {
    const at = row ? group.indexOf(row) : -1;
    nextKey.current = (group[at + 1] ?? group[at - 1])?.key ?? '';
  };
  return { rootRef, headingRef, leaving };
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (err) {
    // The browser refuses without permission or focus, and has no clipboard at all on a page
    // that is not https. The user is told either way.
    reportError('Copying the shopping list', err);
    return false;
  }
}

/** The shopping list: check items off, add, edit, delete, clear, copy and print. */
export function ShoppingListView({ list, recipes, recipesReady, onAddRecipes, notify }: ShoppingListViewProps) {
  const { value, status, saving, problem, update, reload } = list;
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [pickingRecipes, setPickingRecipes] = useState(false);
  const [announcement, setAnnouncement] = useState({ count: 0, text: '' });
  const { rootRef, headingRef, leaving } = useFocusAfterRemoval();
  const closeClear = useCallback(() => setConfirmingClear(false), []);
  const closePicker = useCallback(() => setPickingRecipes(false), []);

  const [edits, setEdits] = useState<readonly OpenEdit[]>([]);
  // The list as it is, for the counts, and as it is shown: an open form stays in its place.
  const rows = useMemo(() => shoppingRows(value), [value]);
  const toBuyCount = rows.filter((row) => !row.item.checked).length;
  const shown = useMemo(() => rowsWithEdits(value, edits), [value, edits]);
  const toBuy = shown.filter((row) => !row.item.checked);
  const done = shown.filter((row) => row.item.checked);
  const ready = status === 'ready';

  // Emptied on another device while the question was open: there is nothing left to clear.
  useLayoutEffect(() => {
    if (!confirmingClear || rows.length > 0) return;
    leaving();
    closeClear();
  });
  // No longer ready under "Add from recipes": the button it would give focus back to is gone, and
  // nothing can be added. It closes, and focus goes to the heading.
  useLayoutEffect(() => {
    if (!pickingRecipes || ready) return;
    leaving();
    closePicker();
  });

  const announce = (text: string) => setAnnouncement((prev) => ({ count: prev.count + 1, text }));

  const copy = async () => {
    const copied = await copyText(listAsText(value));
    notify(copied ? `Copied ${plural(toBuyCount)}.` : 'The list could not be copied.');
  };

  const openEdit = (row: ShownRow) =>
    setEdits((open) => [...open, { row: { ...row, open: true }, at: placeOf(value, row.ids) }]);

  /** Its line may be in the other group by now, so focus may have to go on, as when it is removed. */
  const closeEdit = (group: ShownRow[], row: ShownRow) => {
    leaving(group, row);
    setEdits((open) => open.filter((edit) => edit.row !== row));
  };

  /** `opened` is the row as the form showed it. What joined the row since is not part of the edit. */
  const saveEdit = (opened: ShownRow, changes: Partial<ItemFields>) => {
    if (newsOf(value, opened) === 'deleted') {
      // A new line, with an id of its own: the old one's belongs to what was deleted.
      const item = { ...opened.item, ...changes, id: makeId('item') };
      update(addItem(item));
      announce(`${itemText(item)} added`);
      return;
    }
    if (Object.keys(changes).length === 0) return;
    const change = editRow(opened, changes);
    update(change);
    // The row it is in now, which may be another one's or have more in it.
    const saved = shoppingRows(change(value)).find((row) => row.ids.some((id) => opened.ids.includes(id)));
    announce(saved ? `${itemText(saved.item)} saved` : 'Saved');
  };

  const lines = (group: ShownRow[]) => (
    <ul className="shopping-lines">
      {group.map((row) => (
        <ShoppingListLine
          key={row.key}
          row={row}
          news={row.open ? newsOf(value, row) : null}
          onCheck={(checked) => {
            leaving(group, row);
            update(setChecked(row.ids, checked));
            announce(`${itemText(row.item)}: ${checked ? 'done' : 'to buy'}`);
          }}
          onOpen={() => openEdit(row)}
          onCancel={() => closeEdit(group, row)}
          onSave={(changes) => {
            closeEdit(group, row);
            saveEdit(row, changes);
          }}
          onDelete={() => {
            leaving(group, row);
            update(removeItems(row.ids));
            announce(`${itemText(row.item)} deleted`);
          }}
        />
      ))}
    </ul>
  );

  return (
    <section ref={rootRef} className="shopping" aria-labelledby="shopping-title">
      <div className="shopping-header">
        <div>
          <h2 id="shopping-title" ref={headingRef} className="hero-title" tabIndex={-1}>
            Shopping list
          </h2>
          {rows.length > 0 && (
            <p className="hero-subtitle no-print">
              {toBuyCount} to buy, {rows.length - toBuyCount} done
              {saving && !problem && ' · Saving…'}
            </p>
          )}
          {rows.length === 0 && saving && !problem && <p className="hero-subtitle no-print">Saving…</p>}
        </div>
        {rows.length > 0 && (
          <div className="shopping-actions no-print">
            <button type="button" className="btn btn-ghost" disabled={toBuyCount === 0} onClick={() => void copy()}>
              <Copy size={16} aria-hidden="true" /> Copy
            </button>
            <button type="button" className="btn btn-ghost" disabled={toBuyCount === 0} onClick={() => window.print()}>
              <Printer size={16} aria-hidden="true" /> Print
            </button>
          </div>
        )}
      </div>

      {(problem || status === 'failed') && (
        <div className="alert-banner alert-danger shopping-problem no-print" role="alert">
          <span>{problem ?? 'The shopping list could not be loaded.'}</span>
          <button type="button" className="btn btn-secondary" onClick={reload}>
            <RotateCw size={16} aria-hidden="true" /> {status === 'failed' ? 'Try again' : 'Reload the list'}
          </button>
        </div>
      )}
      {status === 'loading' && (
        <p className="muted-copy" role="status">
          Loading your shopping list…
        </p>
      )}

      {/* A list already on screen stays readable while it is loaded again, or when that fails. */}
      <fieldset className="shopping-body" disabled={!ready}>
        <legend className="sr-only">Items</legend>
        {ready && (
          <ShoppingListAdd
            count={value.items.length}
            onAdd={(item) => {
              update(addItem(item));
              announce(`${itemText(item)} added`);
            }}
          />
        )}
        {ready && (
          <div className="shopping-from-recipes no-print">
            <button type="button" className="btn btn-secondary" onClick={() => setPickingRecipes(true)}>
              <BookOpen size={16} aria-hidden="true" /> Add from recipes
            </button>
          </div>
        )}

        {ready && shown.length === 0 && (
          <div className="empty-state">
            <ShoppingCart size={36} aria-hidden="true" />
            <h3>Nothing to buy</h3>
            <p>
              Type an item above, or choose <span className="shopping-button-name">Add from recipes</span>.
            </p>
          </div>
        )}

        {toBuy.length > 0 && (
          <section aria-labelledby="shopping-to-buy">
            <h3 id="shopping-to-buy" className="shopping-group">
              To buy
            </h3>
            {lines(toBuy)}
          </section>
        )}
        {rows.length > 0 && toBuy.length === 0 && <p className="shopping-all-done">Everything is checked off.</p>}

        {done.length > 0 && (
          <section className="no-print" aria-labelledby="shopping-done">
            <div className="shopping-group-row">
              <h3 id="shopping-done" className="shopping-group">
                Done
              </h3>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  leaving();
                  setEdits((open) => open.filter(({ row }) => !row.item.checked));
                  update(removeCheckedItems(done.flatMap((row) => row.ids)));
                  announce(`${plural(done.length)} cleared`);
                }}
              >
                Clear done
              </button>
            </div>
            {lines(done)}
          </section>
        )}

        {rows.length > 0 && (
          <div className="shopping-clear no-print">
            <button type="button" className="btn btn-danger-outline" onClick={() => setConfirmingClear(true)}>
              Clear all
            </button>
          </div>
        )}
      </fieldset>

      {/* Always in the page, so its text is announced; the key makes a repeated message new. */}
      <div className="sr-only" aria-live="polite">
        {announcement.text && <p key={announcement.count}>{announcement.text}</p>}
      </div>

      {confirmingClear && (
        <ShoppingListClearDialog
          count={rows.length}
          onClose={closeClear}
          onConfirm={() => {
            closeClear();
            leaving();
            setEdits([]);
            update(removeItems(rows.flatMap((row) => row.ids)));
            announce('Shopping list cleared');
          }}
        />
      )}

      {/* What was added is told by the app's own message, as from a recipe's window. */}
      {pickingRecipes && (
        <ShoppingRecipePicker
          list={value}
          recipes={recipes}
          recipesReady={recipesReady}
          onClose={closePicker}
          onAdd={(additions) => {
            closePicker();
            onAddRecipes(additions);
          }}
        />
      )}
    </section>
  );
}
