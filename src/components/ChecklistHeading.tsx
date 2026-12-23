import { useRef } from 'react';
import '../checklistHeading.css';

export interface HeadingAction {
  label: string;
  /** For a screen reader, where the label alone does not say what it is about; contains the label. */
  name?: string;
  onClick: () => void;
}

/** The heading of a list in the recipe view, with buttons that go away once they are pressed. */
export function ChecklistHeading({ title, actions }: { title: string; actions: HeadingAction[] }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  return (
    <div className="section-heading checklist-heading">
      <h3 ref={headingRef} tabIndex={-1}>
        {title}
      </h3>
      {actions.map(({ label, name, onClick }) => (
        <button
          key={label}
          type="button"
          className="text-link no-print"
          aria-label={name}
          onClick={() => {
            onClick();
            // The button goes away, and focus with it.
            headingRef.current?.focus();
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
