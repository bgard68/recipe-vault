import type { useSession } from '../hooks/useSession';
import type { AuthSessionState } from '../types/recipe';
import { DemoAccountDialog } from './DemoAccountDialog';
import { SecurityModal } from './SecurityModal';

interface AccountDialogsProps {
  auth: Pick<ReturnType<typeof useSession>, 'isDemo' | 'refreshToken' | 'onSessionUpdated'>;
  session: AuthSessionState;
  onClose: () => void;
  onSignOut: () => void;
  onDeleteAllData: () => void;
}

/** What "Account" in the header opens: in the demo there is no account to show. */
export function AccountDialogs({ auth, session, onClose, onSignOut, onDeleteAllData }: AccountDialogsProps) {
  if (auth.isDemo) {
    return <DemoAccountDialog onClose={onClose} onSignIn={onSignOut} onDeleteAllData={onDeleteAllData} />;
  }
  return (
    <SecurityModal
      session={session}
      onClose={onClose}
      onRefreshToken={auth.refreshToken}
      onSessionUpdated={auth.onSessionUpdated}
      onSignOut={onSignOut}
      onDeleteAllData={onDeleteAllData}
    />
  );
}
