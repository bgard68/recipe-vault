import { useId } from 'react';
import type { LinkField } from '../hooks/useLinkErrors';

interface RecipeLinkFieldProps {
  name: LinkField;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  /** Why Save refused this link, if it did. */
  error?: string;
  /** Something to know about this link that does not stop it from being saved. */
  note?: string;
}

/** One of the recipe form's link fields, with its error message and its note under it. */
export function RecipeLinkField({ name, label, placeholder, value, onChange, error, note }: RecipeLinkFieldProps) {
  const id = useId();
  const described = [error && `${id}-error`, note && `${id}-note`].filter(Boolean).join(' ');
  return (
    <div className="field">
      {/* Not around the input, as the other fields' labels are: the message would be in its name. */}
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={name}
        type="url"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={error !== undefined}
        aria-describedby={described || undefined}
      />
      {error && (
        <span id={`${id}-error`} className="form-error" role="alert">
          {error}
        </span>
      )}
      {note && (
        <span id={`${id}-note`} className="muted-small field-note">
          {note}
        </span>
      )}
    </div>
  );
}
