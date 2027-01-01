import type { FindTarget } from '../hooks/useFocusAfter';
import type { ManageDemo } from '../hooks/useManageDemo';
import { useManageSection } from '../hooks/useManageSection';
import type { Recipe } from '../types/recipe';
import { noRoomText } from '../utils/publicationMessages';
import { ManageRow } from './ManageRow';
import { ManageSection, NotLoaded } from './ManageSection';
import { optionsButtonId } from './PublicRecipeCard';

const HEADING_ID = 'md-other';
const RETRY_ID = 'md-other-retry';
const publishButtonId = (recipeId: string) => `md-publish-${recipeId}`;

interface OtherRecipesSectionProps {
  manage: ManageDemo;
  /** The ones that match the search, and how many there are without one. */
  found: readonly Recipe[];
  total: number;
  search: string;
  /** See PublicRecipesSection. */
  onStart: (find: FindTarget) => void;
}

/** "My other recipes": every recipe of the owner's that is not public. */
export function OtherRecipesSection({ manage, found, total, search, onStart }: OtherRecipesSectionProps) {
  const { publications, ownList } = manage;
  // Without the public ones it is not known which recipes are not.
  const known = ownList.status === 'ready' && publications.status === 'ready';
  const matches = known ? found : [];
  const section = useManageSection(search, matches.length, true);
  const full = publications.status === 'ready' && publications.publications.length >= publications.limit;

  let text = 'These are not in the demo or given to new accounts.';
  if (ownList.status === 'loading') text = 'Loading your recipes…';
  else if (publications.status !== 'ready') text = 'Shown once your public recipes are loaded.';
  else if (total === 0) text = 'You have no other recipes.';
  else if (full) text = noRoomText(publications.limit);

  let count = '';
  if (known) count = search === '' ? String(total) : `${matches.length} found`;

  const open = (recipeId: string) => {
    // Once it is public its card is in the section above.
    onStart(
      () =>
        document.getElementById(publishButtonId(recipeId)) ??
        document.getElementById(optionsButtonId(recipeId)) ??
        document.getElementById(HEADING_ID)
    );
    manage.openWindow(recipeId);
  };

  const retry = () => {
    onStart(() => document.getElementById(RETRY_ID) ?? document.getElementById(HEADING_ID));
    manage.reloadOwnList();
  };

  return (
    <ManageSection
      id={HEADING_ID}
      title="My other recipes"
      count={count}
      section={section}
      note={
        ownList.status === 'failed' ? (
          <NotLoaded id={RETRY_ID} text={ownList.problem} onRetry={retry} />
        ) : (
          <p className="muted-copy">{text}</p>
        )
      }
    >
      {matches.slice(0, section.limit).map((recipe) => (
        <ManageRow key={recipe.id} recipe={recipe}>
          <button
            id={publishButtonId(recipe.id)}
            type="button"
            className="md-quiet"
            aria-label={`Make ${recipe.title} public`}
            disabled={full}
            onClick={() => open(recipe.id)}
          >
            Make public
          </button>
        </ManageRow>
      ))}
    </ManageSection>
  );
}
