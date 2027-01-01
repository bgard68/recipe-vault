import { useState } from 'react';
import type { FindTarget } from '../hooks/useFocusAfter';
import type { ManageDemo } from '../hooks/useManageDemo';
import { useManageSection } from '../hooks/useManageSection';
import type { Publication } from '../types/publicRecipe';
import type { Recipe } from '../types/recipe';
import { ManageSection, NotLoaded } from './ManageSection';
import { optionsButtonId, PublicRecipeCard } from './PublicRecipeCard';

export const PUBLIC_HEADING_ID = 'md-public';
const RETRY_ID = 'md-public-retry';

interface PublicRecipesSectionProps {
  manage: ManageDemo;
  /** The public ones that match the search. */
  found: readonly Publication[];
  search: string;
  categoryOf: (recipeId: string) => Recipe['category'];
  /** Called as an action starts, with how to find where the focus belongs once it has ended. */
  onStart: (find: FindTarget) => void;
}

/** "My public recipes": what anyone can see now, with its options and the way to take it back. */
export function PublicRecipesSection({ manage, found, search, categoryOf, onStart }: PublicRecipesSectionProps) {
  const { publications, page } = manage;
  const { status } = publications;
  const section = useManageSection(search, found.length, true);
  /** The recipe in whose card the question "Remove …?" is. */
  const [asking, setAsking] = useState<string | null>(null);
  const shown = found.slice(0, section.limit);

  /** Its own Options while it is there, else those of the next card, of the previous one, or the heading. */
  const nearCard = (at: number) => {
    const near = [shown[at], shown[at + 1], shown[at - 1]].filter((one) => one !== undefined);
    return () =>
      near.map(({ recipeId }) => document.getElementById(optionsButtonId(recipeId))).find((button) => button !== null) ??
      document.getElementById(PUBLIC_HEADING_ID);
  };

  let count = '';
  if (status === 'ready') {
    count = search === '' ? `${publications.publications.length} of ${publications.limit}` : `${found.length} found`;
  }
  let note = <p className="muted-copy">Anyone can see these, without signing in.</p>;
  if (status === 'loading') note = <p className="muted-copy">Loading your public recipes…</p>;
  else if (status === 'failed') {
    const text = `Your public recipes could not be loaded. ${publications.problem}`;
    const retry = () => {
      onStart(() => document.getElementById(RETRY_ID) ?? document.getElementById(PUBLIC_HEADING_ID));
      publications.reload();
    };
    note = <NotLoaded id={RETRY_ID} text={text} onRetry={retry} />;
  } else if (publications.publications.length === 0) {
    note = <p className="muted-copy">None yet. Find one of your recipes below and press Make public.</p>;
  }

  return (
    <ManageSection
      id={PUBLIC_HEADING_ID}
      title="My public recipes"
      count={count}
      section={section}
      asCards
      note={note}
      result={
        page.removeProblem && (
          <p className="md-bad" role="alert">
            {page.removeProblem}
          </p>
        )
      }
    >
      {status === 'loading' && [1, 2, 3, 4].map((n) => <li key={n} className="skeleton-card md-skel" />)}
      {shown.map((one, at) => (
        <PublicRecipeCard
          key={one.recipeId}
          publication={one}
          category={categoryOf(one.recipeId)}
          busy={publications.busy}
          asking={asking === one.recipeId}
          onAsk={(isAsking) => setAsking(isAsking ? one.recipeId : null)}
          onOptions={() => {
            // It can be removed in the window too.
            onStart(nearCard(at));
            manage.openWindow(one.recipeId);
          }}
          onRemove={() => {
            onStart(nearCard(at));
            void page.remove(one);
          }}
        />
      ))}
    </ManageSection>
  );
}
