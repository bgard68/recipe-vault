import { HardDrive } from 'lucide-react';

/** Says, for as long as the demo is open, where its recipes are, with the way to a real account. */
export function DemoBar({ onSignIn }: { onSignIn: () => void }) {
  return (
    <div
      className="alert-banner alert-info"
      role="note"
      style={{ alignItems: 'center', justifyContent: 'center' }}
    >
      <HardDrive size={16} />
      <span>Demo: saved only in this browser</span>
      <button type="button" className="btn btn-secondary small" onClick={onSignIn}>
        Sign in
      </button>
    </div>
  );
}
