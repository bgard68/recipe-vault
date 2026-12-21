/**
 * Formats and scales ingredient quantity strings (supports integers, decimals,
 * simple fractions like "1/2", and mixed fractions like "1 1/2").
 */
export function scaleAmount(rawAmount: string, factor: number): string {
  const trimmed = rawAmount.trim();
  if (!trimmed || factor === 1) return trimmed;

  const value = parseQuantity(trimmed);
  if (value === null) return trimmed;

  const scaled = value * factor;
  return formatQuantity(scaled);
}

function parseQuantity(input: string): number | null {
  const mixed = input.match(/^(\d+)\s+(\d+)\/(\d+)$/);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    return den > 0 ? whole + num / den : null;
  }

  const fraction = input.match(/^(\d+)\/(\d+)$/);
  if (fraction) {
    const num = Number(fraction[1]);
    const den = Number(fraction[2]);
    return den > 0 ? num / den : null;
  }

  if (/^\d+(\.\d+)?$/.test(input)) {
    return Number(input);
  }

  return null;
}

const FRACTIONS: Array<{ value: number; symbol: string }> = [
  { value: 0.125, symbol: '1/8' },
  { value: 0.25, symbol: '1/4' },
  { value: 1 / 3, symbol: '1/3' },
  { value: 0.5, symbol: '1/2' },
  { value: 2 / 3, symbol: '2/3' },
  { value: 0.75, symbol: '3/4' },
];

function formatQuantity(value: number): string {
  const whole = Math.floor(value);
  const remainder = value - whole;

  if (remainder < 0.04) {
    return String(whole);
  }
  if (remainder > 0.96) {
    return String(whole + 1);
  }

  for (const frac of FRACTIONS) {
    if (Math.abs(remainder - frac.value) < 0.045) {
      return whole > 0 ? `${whole} ${frac.symbol}` : frac.symbol;
    }
  }

  return Number(value.toFixed(2)).toString();
}

export function formatMinutes(totalMinutes: number): string {
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins === 0 ? `${hrs} hr` : `${hrs} hr ${mins}m`;
}

export function parseIngredientLine(line: string, id: string) {
  const trimmed = line.trim();
  const match = trimmed.match(
    /^(\d+(?:\s+\d+\/\d+|\/\d+|\.\d+)?)\s*(tbsp|tsp|cups?|oz|lb|lbs|g|kg|ml|l|cloves?|cans?|bunch|fillets?|large|medium|small|pinch|dash|slices?)?\b\s*(.*)$/i
  );
  // The \b makes a unit end at a word boundary. Without it "2 large eggs" matched unit "l"
  // and item "arge eggs", and "2 lbs flour" matched "lb" + "s flour".

  if (match && match[3]) {
    return {
      id,
      amount: match[1].trim(),
      unit: (match[2] ?? '').trim(),
      item: match[3].trim(),
    };
  }

  return { id, amount: '', unit: '', item: trimmed };
}

export function makeId(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * The form's message for an http link, or undefined. New links must be https (the API refuses
 * http with "<field> must be an https URL."), but a link stored before that rule is resent
 * unchanged on every save and stays allowed, as on the server (RecipeLink.TryNormalize). Any
 * other bad value is left to the API to report.
 */
export function httpLinkError(label: string, value: string, stored?: string): string | undefined {
  const trimmed = value.trim();
  if (!trimmed || trimmed === stored) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    // new URL throws TypeError for a string that is not an absolute URL: not an http link, so
    // not this check's business; the API refuses it with its own message. Anything else is a
    // bug and is rethrown.
    if (!(err instanceof TypeError)) throw err;
    return undefined;
  }
  if (parsed.protocol !== 'http:' || parsed.href === stored) return undefined;
  return `${label} must start with https:// - http links are not accepted.`;
}

/** An http(s) link to render, or undefined. http stays allowed here: links saved before the
 * https-only rule must still open. */
export function safeExternalUrl(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.toString()
      : undefined;
  } catch (err) {
    // new URL throws TypeError for a string that is not an absolute URL. Such a value is
    // simply not rendered as a link, the same outcome as a javascript: or data: URL above.
    // Anything else is a bug and is rethrown.
    if (!(err instanceof TypeError)) throw err;
    return undefined;
  }
}
