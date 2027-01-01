import { useEffect, useRef, useState } from 'react';

/** One action in progress, and the session it belongs to. */
export interface SessionRun {
  key: string;
  isCurrent: () => boolean;
}

/**
 * The actions in progress for the current session, one at a time per key. `active` is state, so
 * a render can disable a button by it; `begin` checks a ref, which is set at once, so a double
 * click cannot start the action twice before that render.
 *
 * A run is let go as soon as its session ends, not when its request does: that request may take
 * minutes, and must not keep the action busy for the next person. Its late `end` then changes
 * nothing, even if the next session has started the same action. useImportExport does the same,
 * and also aborts its request.
 */
export function useSessionRuns(captureSession: () => () => boolean) {
  const runs = useRef(new Map<string, SessionRun>());
  const [active, setActive] = useState<ReadonlySet<string>>(new Set());
  const publish = () => setActive(new Set(runs.current.keys()));

  // A session change is React state in useSession, so it always renders the app, and this effect
  // runs after every render.
  useEffect(() => {
    const ended = [...runs.current.values()].filter((run) => !run.isCurrent());
    if (ended.length === 0) return;
    for (const run of ended) runs.current.delete(run.key);
    publish();
  });

  /** Whether this session is running it, also before the next render. */
  const isRunning = (key: string): boolean => runs.current.get(key)?.isCurrent() === true;

  /** Starts the action, or returns null when this session is already running it. */
  const begin = (key: string): SessionRun | null => {
    if (isRunning(key)) return null;
    const run = { key, isCurrent: captureSession() };
    runs.current.set(key, run);
    publish();
    return run;
  };

  /** Ends the action; call it in a `finally`. Does nothing for a run already let go. */
  const end = (run: SessionRun) => {
    if (runs.current.get(run.key) !== run) return;
    runs.current.delete(run.key);
    publish();
  };

  return { active, isRunning, begin, end };
}
