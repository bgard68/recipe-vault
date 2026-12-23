import { useEffect, useState, type RefObject } from 'react';
import { httpLinkError } from '../utils/format';

type LinkValues = { imageUrl?: string; sourceUrl?: string };

export type LinkField = keyof LinkValues;

/** The message for each link field that Save refused. */
export type LinkErrors = Partial<Record<LinkField, string>>;

/**
 * The recipe form's check of its two links. A refused link's message is shown at its field, which
 * may be off screen when Save is pressed, so each refused Save takes the user to the first one.
 */
export function useLinkErrors(formRef: RefObject<HTMLFormElement | null>) {
  const [linkErrors, setLinkErrors] = useState<LinkErrors>({});
  // Counted apart from the messages, so that correcting one link does not move the focus.
  const [refusals, setRefusals] = useState(0);

  // After the render that marks the fields.
  useEffect(() => {
    if (refusals === 0) return;
    const input = formRef.current?.querySelector<HTMLInputElement>('input[type="url"][aria-invalid="true"]');
    input?.focus({ preventScroll: true });
    // The whole field, because its message is below the input.
    input?.closest('.field')?.scrollIntoView({ block: 'nearest' });
  }, [refusals, formRef]);

  /** Checks both links before a save; false when one is refused. `stored` links stay allowed. */
  const checkLinks = (entered: LinkValues, stored?: LinkValues | null): boolean => {
    const imageUrl = httpLinkError('Photo URL', entered.imageUrl ?? '', stored?.imageUrl);
    const sourceUrl = httpLinkError('Source URL', entered.sourceUrl ?? '', stored?.sourceUrl);
    setLinkErrors({ imageUrl, sourceUrl });
    if (!imageUrl && !sourceUrl) return true;
    setRefusals((n) => n + 1);
    return false;
  };

  const clearLinkError = (field: LinkField) => setLinkErrors((prev) => ({ ...prev, [field]: undefined }));

  return { linkErrors, checkLinks, clearLinkError, clearLinkErrors: () => setLinkErrors({}) };
}
