import { Copy, Printer, RotateCw, ShoppingCart } from 'lucide-react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { KITCHEN_LIMITS, type ShoppingList, type UserDocument } from '../types/kitchen';
import { reportError } from '../utils/errors';
import { occurrenceKeys } from '../utils/listKeys';
import {
  addItem,
  editRow,
  itemText,
  listAsText,
  removeCheckedItems,
  removeItems,
  setChecked,
  shoppingRows,
  type ItemFields,
  type ShoppingRow,
} from '../utils/shoppingList';
import '../shoppingList.css';
import { ShoppingListAdd } from './ShoppingListAdd';
import { ShoppingListClearDialog } from './ShoppingListClearDialog';
import { ShoppingListLine } from './ShoppingListLine';

interface ShoppingListViewProps {
  list: UserDocument<ShoppingList>;
  notify: (message: string) => void;
}

interface Row extends ShoppingRow {
  key: string;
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
  const leaving = (group: Row[] = [], row?: Row) => {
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
export function ShoppingListView({ list, notify }: ShoppingListViewProps) {
  const { value, status, saving, problem, update, reload } = list;
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [announcement, setAnnouncement] = useState({ count: 0, text: '' });
  const { rootRef, headingRef, leaving } = useFocusAfterRemoval();
  const closeClear = useCallback(() => setConfirmingClear(false), []);

  const rows = useMemo(() => {
    const combined = shoppingRows(value);
    const keys = occurrenceKeys(combined.map((row) => row.ids[0]));
    return combined.map((row, index): Row => ({ ...row, key: keys[index] }));
  }, [value]);
  const toBuy = rows.filter((row) => !row.item.checked);
  const done = rows.filter((row) => row.item.checked);
  const ready = status === 'ready';

  // Emptied on another device while the question was open: there is nothing left to clear.
  useLayoutEffect(() => {
    if (!confirmingClear || rows.length > 0) return;
    leaving();
    closeClear();
  });

  const announce = (text: string) => setAnnouncement((prev) => ({ count: prev.count + 1, text }));

  const copy = async () => {
    const copied = await copyText(listAsText(value));
    notify(copied ? `Copied ${plural(toBuy.length)}.` : 'The list could not be copied.');
  };

  /** `opened` is the row as the form showed it. What joined the row since is not part of the edit. */
  const edit = (opened: ShoppingRow, changes: Partial<ItemFields>) => {
    const change = editRow(opened, changes);
    update(change);
    // The row it is in now, which may be another one's or have more in it.
    const saved = shoppingRows(change(value)).find((row) => row.ids.some((id) => opened.ids.includes(id)));
    announce(saved ? `${itemText(saved.item)} saved` : 'Saved');
  };

  const lines = (group: Row[]) => (
    <ul className="shopping-lines">
      {group.map((row) => (
        <ShoppingListLine
          key={row.key}
          lineId={row.key}
          row={row}
          onCheck={(checked) => {
            leaving(group, row);
            update(setChecked(row.ids, checked));
            announce(`${itemText(row.item)}: ${checked ? 'done' : 'to buy'}`);
          }}
          onEdit={(opened, changes) => {
            if (Object.keys(changes).length === 0) return;
            leaving(group, row);
            edit(opened, changes);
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
              {toBuy.length} to buy, {done.length} done
              {saving && !problem && ' · Saving…'}
            </p>
          )}
          {rows.length === 0 && saving && !problem && <p className="hero-subtitle no-print">Saving…</p>}
        </div>
        {rows.length > 0 && (
          <div className="shopping-actions no-print">
            <button type="button" className="btn btn-ghost" disabled={toBuy.length === 0} onClick={() => void copy()}>
              <Copy size={16} aria-hidden="true" /> Copy
            </button>
            <button type="button" className="btn btn-ghost" disabled={toBuy.length === 0} onClick={() => window.print()}>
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
            full={value.items.length >= KITCHEN_LIMITS.shoppingItems}
            onAdd={(item) => {
              update(addItem(item));
              announce(`${itemText(item)} added`);
            }}
          />
        )}

        {ready && rows.length === 0 && (
          <div className="empty-state">
            <ShoppingCart size={36} aria-hidden="true" />
            <h3>Nothing to buy</h3>
            <p>Type an item above, or add the ingredients of a recipe.</p>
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
            update(removeItems(rows.flatMap((row) => row.ids)));
            announce('Shopping list cleared');
          }}
        />
      )}
    </section>
  );
}
