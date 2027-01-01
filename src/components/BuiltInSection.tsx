import { Check } from 'lucide-react';
import { DEMO_RECIPES } from '../data/demoRecipes';
import { INITIAL_RECIPES } from '../data/seedRecipes';
import type { FindTarget } from '../hooks/useFocusAfter';
import type { ManageDemo } from '../hooks/useManageDemo';
import type { ManageLists } from '../hooks/useManageLists';
import { useManageSection } from '../hooks/useManageSection';
import type { Recipe } from '../types/recipe';
import { ManageRow } from './ManageRow';
import { ManageSection } from './ManageSection';

const HEADING_ID = 'md-built';
const COPY_ALL_ID = 'md-copy-all';
const copyButtonId = (builtInId: string) => `md-copy-${builtInId}`;
const FOR_NEW_ACCOUNTS = new Set(INITIAL_RECIPES.map(({ id }) => id));

interface BuiltInSectionProps {
  manage: ManageDemo;
  lists: ManageLists;
  search: string;
  /** See PublicRecipesSection. */
  onStart: (find: FindTarget) => void;
}

/** "Built into the app": the recipes the demo always has, to copy into the owner's own. */
export function BuiltInSection({ manage, lists, search, onStart }: BuiltInSectionProps) {
  const { adding, ownList } = manage;
  const { builtIn, isMissing, photosMissing } = lists;
  const section = useManageSection(search, builtIn.length, false);
  const known = ownList.status === 'ready';
  const shown = builtIn.slice(0, section.limit);
  const missing = isMissing.size;

  let about = 'Always in the demo.';
  if (known && missing === 0) about += ' You have them all.';
  else if (known) about += ` ${missing} of them ${missing === 1 ? 'is' : 'are'} not in your recipes.`;

  let copyAll = '';
  if (adding.adding) copyAll = 'Working…';
  else if (missing > 1) copyAll = `Copy all ${missing} to my recipes`;
  else if (missing === 1) copyAll = 'Copy 1 to my recipes';
  else if (photosMissing > 0) copyAll = `Add ${photosMissing} missing photo${photosMissing === 1 ? '' : 's'}`;

  const copy = (recipe: Recipe, at: number) => {
    // Its own button when it could not be copied.
    const next = shown.slice(at).map(({ id }) => copyButtonId(id));
    onStart(
      () =>
        next.map((id) => document.getElementById(id)).find((button) => button !== null) ??
        document.getElementById(HEADING_ID)
    );
    void adding.add(recipe);
  };

  return (
    <ManageSection
      id={HEADING_ID}
      title="Built into the app"
      count={search === '' ? String(DEMO_RECIPES.length) : `${builtIn.length} found`}
      section={section}
      note={!adding.note && <p className="muted-copy">{about}</p>}
      result={
        // Always in the page, or a screen reader may miss its text. The number is only for the eye: read out
        // at every photo it would never stop.
        <p className="muted-copy" role="status">
          {adding.progress && <span aria-hidden="true">{adding.progress}</span>}
          {adding.note && <span className={adding.progress ? 'sr-only' : undefined}>{adding.note}</span>}
        </p>
      }
      action={
        known &&
        copyAll && (
          <button
            id={COPY_ALL_ID}
            type="button"
            className="btn btn-secondary"
            disabled={adding.adding}
            onClick={() => {
              onStart(() => document.getElementById(COPY_ALL_ID) ?? document.getElementById(HEADING_ID));
              void adding.add();
            }}
          >
            {copyAll}
          </button>
        )
      }
    >
      {shown.map((recipe, at) => (
        <ManageRow
          key={recipe.id}
          recipe={recipe}
          note={FOR_NEW_ACCOUNTS.has(recipe.id) ? 'Also for new accounts' : undefined}
        >
          {known &&
            (isMissing.has(recipe.id) ? (
              <button
                id={copyButtonId(recipe.id)}
                type="button"
                className="md-quiet"
                aria-label={`Copy ${recipe.title} to my recipes`}
                disabled={adding.adding}
                onClick={() => copy(recipe, at)}
              >
                Copy
              </button>
            ) : (
              <span className="md-have">
                <Check size={16} aria-hidden="true" /> You have it
              </span>
            ))}
        </ManageRow>
      ))}
    </ManageSection>
  );
}
