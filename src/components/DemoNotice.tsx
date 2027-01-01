import type { ReactNode } from 'react';
import type { UpdatedAll } from '../hooks/useRowResults';
import '../manageDemo.css';
import type { DemoRow } from '../utils/demoRows';
import {
  editedText,
  notUpdatedAtAllText,
  onlyToLookAtText,
  partlyUpdatedText,
  updatingText,
  type NoticeText,
} from '../utils/demoRowText';

interface DemoNoticeProps {
  rows: readonly DemoRow[];
  /** How far "Update all" is; null when it does not run. */
  progress: { done: number; total: number; title: string } | null;
  /** What the last one came to. With a `problem` nothing was sent, as the list could not be read. */
  result: UpdatedAll | null;
  /** Why each that it could not update failed, by the `id` of the row. */
  failures: ReadonlyMap<string, string>;
  busy: boolean;
  onUpdateAll: () => void;
  /** What shows when there is nothing to say about updates: the question about same names. */
  children?: ReactNode;
}

const titlesOf = (rows: readonly DemoRow[]) => rows.map(({ recipe }) => recipe.title);

/** What the last "Update all" came to, with the names of those that failed; null when none did. */
export function resultText(
  rows: readonly DemoRow[],
  result: UpdatedAll | null,
  failures: ReadonlyMap<string, string>
): NoticeText | null {
  if (!result || 'problem' in result || result.failed === 0) return null;
  const failed = rows.filter(({ id }) => failures.has(id));
  return partlyUpdatedText(result.updated, result.failed, titlesOf(failed));
}

/** The one notice at the top of "Manage demo": the first of these that applies, or none. */
export function DemoNotice({ rows, progress, result, failures, busy, onUpdateAll, children }: DemoNoticeProps) {
  if (progress) return <NoticeBox text={updatingText(progress.done, progress.total, progress.title)} />;

  const button = (label: string) => (
    <button type="button" className="btn btn-primary" disabled={busy} onClick={onUpdateAll}>
      {label}
    </button>
  );
  if (result && 'problem' in result) return <NoticeBox text={notUpdatedAtAllText(result.problem)}>{button('Try again')}</NoticeBox>;
  const notAll = resultText(rows, result, failures);
  if (notAll) return <NoticeBox text={notAll}>{button('Try again')}</NoticeBox>;

  const edited = rows.filter(({ edit }) => edit !== 'none');
  if (edited.some(({ edit }) => edit === 'update')) {
    const isOnlyDemo = edited.every(({ oldVersionIn }) => oldVersionIn === 'demo');
    return <NoticeBox text={editedText(edited.length, isOnlyDemo)}>{button('Update all')}</NoticeBox>;
  }
  if (edited.length > 0) return <NoticeBox text={onlyToLookAtText(titlesOf(edited))} />;
  return children;
}

interface NoticeBoxProps {
  text: NoticeText;
  /** Its buttons. */
  children?: ReactNode;
}

export function NoticeBox({ text: { heading, detail }, children }: NoticeBoxProps) {
  return (
    <div className="md-notice">
      <div className="md-notice-text">
        <p>
          <strong>{heading}</strong>
        </p>
        {detail && <p className="md-place">{detail}</p>}
      </div>
      {children && <div className="md-notice-go">{children}</div>}
    </div>
  );
}
