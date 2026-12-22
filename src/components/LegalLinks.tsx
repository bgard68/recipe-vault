/**
 * Links to the privacy policy and terms. They open in a new tab: sign-in tokens live only in this
 * page's memory, so leaving the page would sign the user out.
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
