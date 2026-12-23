import { ChefHat } from 'lucide-react';

/** The whole page until it is known who is signed in. `slowStart`: the API is still waking up. */
export function SessionCheck({ slowStart }: { slowStart: boolean }) {
  return (
    <div className="auth-page">
      <div className="empty-state">
        <ChefHat size={38} />
        <p>Checking session...</p>
        {slowStart && (
          <p role="status">
            Waking up the recipe service. After a quiet spell this can take up to a minute and a
            half.
          </p>
        )}
      </div>
    </div>
  );
}
