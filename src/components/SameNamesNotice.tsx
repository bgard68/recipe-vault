import { sameNamesText } from '../utils/demoRowText';
import { NoticeBox } from './DemoNotice';

interface SameNamesNoticeProps {
  /** Of the owner's recipes that have the same name as one of the app's. */
  titles: readonly string[];
  busy: boolean;
  /** Why the last answer was not saved. */
  failure?: string;
  onUseMine: () => void;
  onKeepBoth: () => void;
}

/** Asks once whether recipes copied before are to take the place of the app's. Neither answer sends a recipe out. */
export function SameNamesNotice({ titles, busy, failure, onUseMine, onKeepBoth }: SameNamesNoticeProps) {
  if (titles.length === 0) return null;
  return (
    <>
      <NoticeBox text={sameNamesText(titles)}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={onUseMine}>
          Use mine
        </button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onKeepBoth}>
          Keep both
        </button>
      </NoticeBox>
      {failure && (
        <p className="md-bad" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}
