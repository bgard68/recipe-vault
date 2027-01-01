import { useShowMore } from '../hooks/useShowMore';
import '../manageDemo.css';
import { findRows, type DemoRow } from '../utils/demoRows';
import { copyAllText, toCopyText } from '../utils/demoRowText';
import { DemoListRow, type DemoRowActions } from './DemoListRow';

interface DemoListProps {
  rows: readonly DemoRow[];
  search: string;
  actions: DemoRowActions;
  onCopyAll: () => void;
  /** The `id` of the row that an action runs on. */
  working: string | null;
  busy: boolean;
  /** Why the last action failed, by the `id` of the row. */
  failures: ReadonlyMap<string, string>;
}

/** Every recipe of "Manage demo", and under them the offer to copy those of the app that can be copied. */
export function DemoList({ rows, search, actions, onCopyAll, working, busy, failures }: DemoListProps) {
  const { shown, listRef, more, showMore } = useShowMore(findRows(rows, search), search);
  const toCopy = rows.filter(({ canCopy }) => canCopy).length;
  return (
    <>
      <ul className="md-rows" ref={listRef}>
        {shown.map((row) => (
          <DemoListRow
            key={row.key}
            row={row}
            actions={actions}
            working={working === row.id}
            busy={busy}
            failure={failures.get(row.id)}
          />
        ))}
      </ul>
      {more > 0 && (
        <button type="button" className="btn btn-secondary md-more" onClick={showMore}>
          Show {more} more
        </button>
      )}
      {/* It is about all of them, so not under what a search has found. */}
      {toCopy > 0 && !search && (
        <div className="md-copy-all">
          <p className="md-place">{toCopyText(toCopy)}</p>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCopyAll}>
            {copyAllText(toCopy)}
          </button>
        </div>
      )}
    </>
  );
}

/** In the place of the list while it is not known what is in the demo. The page says that it loads. */
export function DemoListLoading() {
  return (
    <ul className="md-rows" aria-hidden="true">
      {[1, 2, 3, 4].map((row) => (
        <li key={row} className="md-row">
          <div className="md-thumb md-grey" />
          <div className="md-about">
            <div className="md-grey md-grey-line" />
          </div>
        </li>
      ))}
    </ul>
  );
}
