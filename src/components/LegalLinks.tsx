/**
 * Links to the privacy policy and terms. They open in a new tab, so that whatever is open here stays
 * as it is. noopener also keeps this tab's stored sign-in from being copied into the new one.
 */
export function LegalLinks() {
  return (
    <>
      <a className="text-link" href="/privacy.html" target="_blank" rel="noopener">
        Privacy Policy
      </a>{' '}
      ·{' '}
      <a className="text-link" href="/terms.html" target="_blank" rel="noopener">
        Terms of Use
      </a>
    </>
  );
}
