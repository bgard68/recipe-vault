// The link to a shared recipe: https://<site>/#share=<token>. The browser never sends the part
// after # to a server, so the token reaches no log on the way to the page.

const SHARE_PREFIX = '#share=';

// 32 random bytes in base64url without padding.
const SHARE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function isShareToken(value: unknown): value is string {
  return typeof value === 'string' && SHARE_TOKEN.test(value);
}

// The API's own rule for the address (its Sharing:ReportEmail setting). It lets through nothing
// that could add a recipient or a header to the link below.
const REPORT_ADDRESS = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export function isReportAddress(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 254 && REPORT_ADDRESS.test(value);
}

/**
 * Untrusted text on one line, without the characters that turn the text direction round (U+202E and
 * its like), which can make a subject read as something else, and without the lone surrogates that
 * encodeURIComponent throws on.
 */
function oneLine(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\p{Bidi_Control}/gu, '')
    .replace(/\p{Cs}/gu, String.fromCharCode(0xfffd));
}

/**
 * A mailto: link that reports a shared recipe. The email names the share link, so that whoever
 * reads the report can find the recipe; it is sent only if the visitor sends it. `address` must
 * have passed isReportAddress.
 */
export function buildReportLink(address: string, title: string, shareLink: string): string {
  return buildMailtoLink(address, `Report a shared recipe: ${oneLine(title)}`, [
    'What is wrong with this recipe?',
    '',
    '',
    `The recipe: ${shareLink}`,
  ]);
}

/** A mailto: link with every part encoded. `address` must have passed isReportAddress. */
export function buildMailtoLink(address: string, subject: string, bodyLines: readonly string[]): string {
  const [name, domain] = address.split('@');
  return (
    `mailto:${encodeURIComponent(name)}@${encodeURIComponent(domain)}` +
    `?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyLines.join('\r\n'))}`
  );
}

export function buildShareLink(origin: string, token: string): string {
  return `${origin}/${SHARE_PREFIX}${token}`;
}

/**
 * What follows "#share=" in the address, or null when the address is not a share link. It may be
 * malformed: a damaged link must get the "does not work" page, not the app's front page, so the
 * page checks it with isShareToken.
 */
export function sharedTokenFromHash(hash: string): string | null {
  return hash.startsWith(SHARE_PREFIX) ? hash.slice(SHARE_PREFIX.length) : null;
}
