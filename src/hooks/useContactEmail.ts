import { useState } from 'react';
import { getApiBearerToken } from '../api/authEntra';
import { captureApiSession } from '../api/authSessionStore';
import { getContactEmail } from '../api/contactApi';
import { reportError } from '../utils/errors';
import { shareProblem } from '../utils/shareProblems';
import { useSessionRuns } from './useSessionRuns';

const API = { getToken: getApiBearerToken };

export type ContactState =
  | { kind: 'hidden' }
  | { kind: 'shown'; address: string }
  /** The API has no address to give. */
  | { kind: 'none' }
  | { kind: 'failed'; problem: string };

/**
 * The contact address, asked for only when the user wants it. It belongs to the session the account
 * window opened in: after that ends nothing is sent, and a late answer is dropped.
 */
export function useContactEmail() {
  const [isCurrent] = useState(() => captureApiSession());
  const runs = useSessionRuns(() => isCurrent);
  const [state, setState] = useState<ContactState>({ kind: 'hidden' });

  const load = async (): Promise<void> => {
    const run = runs.begin('contact');
    if (!run) return;
    setState({ kind: 'hidden' });
    try {
      const address = await getContactEmail({ isSessionCurrent: isCurrent }, API);
      if (isCurrent()) setState(address === null ? { kind: 'none' } : { kind: 'shown', address });
    } catch (err) {
      // The next person must not read about this failure.
      if (!isCurrent()) return;
      reportError('Get the contact email', err);
      setState({ kind: 'failed', problem: `We could not get the contact email. ${shareProblem(err)}` });
    } finally {
      runs.end(run);
    }
  };

  return { state, loading: runs.active.has('contact'), load };
}
