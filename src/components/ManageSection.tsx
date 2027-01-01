import { ChevronDown, RotateCcw } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ManageSectionState } from '../hooks/useManageSection';

interface ManageSectionProps {
  /** Of its heading, which can get the focus. */
  id: string;
  title: string;
  /** Beside the title; '' while it is not known. */
  count: string;
  section: ManageSectionState;
  /** Under the heading: what the list is. */
  note: ReactNode;
  action?: ReactNode;
  /** What the last action came to. Shown while the section is closed too: a search can close it meanwhile. */
  result?: ReactNode;
  /** Its list as cards, not as rows. */
  asCards?: boolean;
  /** The part of the list that is shown. */
  children?: ReactNode;
}

/** A section of "Manage demo" that opens and closes. Closed, nothing of its list is in the page. */
export function ManageSection(props: ManageSectionProps) {
  const { id, title, count, section, note, action, result, asCards, children } = props;
  const { open, more } = section;
  return (
    <section className={`md-part${open ? ' is-open' : ''}`} aria-labelledby={id}>
      <div className="md-head">
        <h3>
          <button type="button" id={id} aria-expanded={open} aria-controls={`${id}-list`} onClick={section.toggle}>
            <ChevronDown size={20} aria-hidden="true" />
            <span className="md-name">{title}</span>
            <span className="md-count">{count}</span>
          </button>
        </h3>
      </div>
      {/* The result keeps its place in here, or opening the section would have it read out again. */}
      <div className="md-intro">
        {open && note}
        {result}
        {open && action}
      </div>
      <div id={`${id}-list`} className="md-body" hidden={!open}>
        {open && (
          <>
            <ul ref={section.listRef} className={asCards ? 'md-cards' : 'md-list'}>
              {children}
            </ul>
            {more > 0 && (
              <button type="button" className="btn btn-ghost md-more" onClick={section.showMore}>
                {`Show ${more} more`}
                <span className="sr-only"> of {title}</span>
              </button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

interface NotLoadedProps {
  /** Of its button. */
  id: string;
  text: string;
  onRetry: () => void;
}

/** In place of the note when a list could not be loaded. */
export function NotLoaded({ id, text, onRetry }: NotLoadedProps) {
  return (
    <div className="alert-banner alert-danger md-problem" role="alert">
      <span>{text}</span>
      <button id={id} type="button" className="btn btn-secondary" onClick={onRetry}>
        <RotateCcw size={16} aria-hidden="true" /> Try again
      </button>
    </div>
  );
}
