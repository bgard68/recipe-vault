import { BookOpen, Copy, Printer, RotateCw, Send, ShoppingCart } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useState } from 'react';
import { useShoppingListFocus } from '../hooks/useShoppingListFocus';
import { useShoppingListOrder } from '../hooks/useShoppingListOrder';
import type { ShoppingList, UserDocument } from '../types/kitchen';
import type { Recipe } from '../types/recipe';
import { deviceSender } from '../utils/deviceShare';
import { reportError } from '../utils/errors';
import { makeId } from '../utils/format';
import type { ShoppingAddition } from '../utils/mealPlan';
import { shoppingListMessage } from '../utils/messageText';
import { newsOf, placeOf, rowsWithEdits, type OpenEdit, type ShownRow } from '../utils/openEdits';
import {
  addItem,
  checkRow,
  editRow,
  listAsText,
  removeCheckedItems,
  removeItems,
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

/** The shopping list: check items off, add, move, edit, delete, clear, send, copy and print. */
export function ShoppingListView({ list, recipes, recipesReady, onAddRecipes, notify }: ShoppingListViewProps) {
  const { value, status, saving, problem, update, reload } = list;
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [pickingRecipes, setPickingRecipes] = useState(false);
  const [announcement, setAnnouncement] = useState({ count: 0, text: '' });
  const { rootRef, headingRef, leaving, moving } = useShoppingListFocus();
  const closeClear = useCallback(() => setConfirmingClear(false), []);
  const closePicker = useCallback(() => setPickingRecipes(false), []);

  const [edits, setEdits] = useState<readonly OpenEdit[]>([]);
  // The list as it is, for the counts, and as it is shown: an open form stays in its place.
  const rows = useMemo(() => shoppingRows(value), [value]);
  const toBuyCount = rows.filter((row) => !row.item.checked).length;
  const shown = useMemo(() => rowsWithEdits(value, edits), [value, edits]);
  const checkedRows = shown.filter((row) => row.item.checked);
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
  const { listRef, arrowsOn, draggedKey, gripProps, move } = useShoppingListOrder({ list, shown, moving, announce });

  const send = deviceSender(notify);
  const copy = async () => {
    const copied = await copyText(listAsText(value));
    notify(copied ? `Copied ${plural(toBuyCount)}.` : 'The list could not be copied.');
  };

  const openEdit = (row: ShownRow) =>
    setEdits((open) => [...open, { row: { ...row, open: true }, at: placeOf(value, row.ids) }]);

  /** Its line may be deleted or part of another one by now, so focus may have to go on. */
  const closeEdit = (row: ShownRow) => {
    leaving(shown, row);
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

  return (
    <section ref={rootRef} className="shopping" aria-labelledby="shopping-title">
      <div className="shopping-header">
        <div>
          <h2 id="shopping-title" ref={headingRef} className="hero-title" tabIndex={-1}>
            Shopping list
          </h2>
          {rows.length > 0 && (
            <p className="hero-subtitle no-print">
              {toBuyCount} to buy, {rows.length - toBuyCount} checked off
              {saving && !problem && ' · Saving…'}
            </p>
          )}
          {rows.length === 0 && saving && !problem && <p className="hero-subtitle no-print">Saving…</p>}
        </div>
        {rows.length > 0 && (
          <div className="shopping-actions no-print">
            {send && (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={toBuyCount === 0}
                onClick={() => send({ text: shoppingListMessage(value) })}
              >
                <Send size={16} aria-hidden="true" /> Send
              </button>
            )}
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

        {rows.length > 0 && checkedRows.length === shown.length && (
          <p className="shopping-all-done">Everything is checked off.</p>
        )}
        {ready && shown.length > 1 && (
          <p className="ingredient-hint narrow-only no-print">Drag the dots to reorder, or press them for arrows.</p>
        )}
        {shown.length > 0 && (
          <ul ref={listRef} className="shopping-lines" data-dragging={draggedKey !== null ? '' : undefined}>
            {shown.map((row, index) => (
              <ShoppingListLine
                key={row.key}
                row={row}
                isFirst={index === 0}
                isLast={index === shown.length - 1}
                isDragged={row.key === draggedKey}
                showArrows={row.key === arrowsOn}
                gripProps={gripProps(row.key)}
                news={row.open ? newsOf(value, row) : null}
                onCheck={(checked) => {
                  // It stays in its place, unless it becomes one row with a line above it.
                  leaving(shown, row);
                  update(checkRow(row, checked));
                  announce(`${itemText(row.item)}: ${checked ? 'checked off' : 'to buy'}`);
                }}
                onMove={(direction) => move(row, direction)}
                onOpen={() => openEdit(row)}
                onCancel={() => closeEdit(row)}
                onSave={(changes) => {
                  closeEdit(row);
                  saveEdit(row, changes);
                }}
                onDelete={() => {
                  leaving(shown, row);
                  update(removeItems(row.ids));
                  announce(`${itemText(row.item)} deleted`);
                }}
              />
            ))}
          </ul>
        )}

        {rows.length > 0 && (
          <div className="shopping-clear no-print">
            {checkedRows.length > 0 && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  leaving();
                  setEdits((open) => open.filter(({ row }) => !row.item.checked));
                  update(removeCheckedItems(checkedRows.flatMap((row) => row.ids)));
                  announce(`${plural(checkedRows.length)} cleared`);
                }}
              >
                Clear checked items
              </button>
            )}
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
