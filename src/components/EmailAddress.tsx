import { Fragment } from 'react';

/**
 * An email address that, where it does not fit on one line, breaks after an @ or a dot. A <wbr> adds
 * no character, so the copied text is still the address. A part that is too long by itself needs
 * `overflow-wrap: anywhere` around it.
 */
export function EmailAddress({ address }: { address: string }) {
  const parts = address.match(/[^@.]+[@.]*|[@.]+/g) ?? [];
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}
