import { useEffect, useState } from 'react';

/**
 * How long the current sign-in is good for. The app renews it by itself with the next request to
 * the recipe service, so running out is nothing to act on.
 */
function timeLeft(expiresAt: string, now: number): string {
  const seconds = Math.floor((new Date(expiresAt).getTime() - now) / 1000);
  if (!(seconds > 0)) return 'Renews on next use';
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

/** Counts down every second, and shows a renewed sign-in's time as soon as it is passed in. */
export function SignInTimeLeft({ expiresAt }: { expiresAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [expiresAt]);
  return <>{timeLeft(expiresAt, now)}</>;
}
