import { Search } from 'lucide-react';
import { useState } from 'react';
import { DEMO_RECIPES } from '../data/demoRecipes';
import { INITIAL_RECIPES } from '../data/seedRecipes';
import { useFocusAfter } from '../hooks/useFocusAfter';
import type { ManageDemo } from '../hooks/useManageDemo';
import { useManageLists } from '../hooks/useManageLists';
import '../manageDemo.css';
import type { Recipe } from '../types/recipe';
import { demoCountsText } from '../utils/demoPanelText';
import { matchesText } from '../utils/sharedMessages';
import { BuiltInSection } from './BuiltInSection';
import { DemoUpdatePanel } from './DemoUpdatePanel';
import { OtherRecipesSection } from './OtherRecipesSection';
import { PublicRecipesSection } from './PublicRecipesSection';

interface ManageDemoViewProps {
  manage: ManageDemo;
  recipes: Recipe[];
}

/** The owner's page for what the demo and new accounts show, and for copying the app's own recipes. */
export function ManageDemoView({ manage, recipes }: ManageDemoViewProps) {
  const { publications, adding, ownList } = manage;
  const [typed, setTyped] = useState('');
  const search = typed.trim();
  const lists = useManageLists(recipes, publications.publications, search);
  const { publicOnes, others, builtIn } = lists;
  const isLoading = publications.status === 'loading' || ownList.status === 'loading';
  // The focus belongs in the window until that closes.
  const onStart = useFocusAfter(publications.busy || adding.adding || isLoading || manage.window.recipe !== null);
  const categoryOf = (recipeId: string) => recipes.find(({ id }) => id === recipeId)?.category ?? 'Dinner';

  const othersFound = ownList.status === 'ready' && publications.status === 'ready' ? others.length : 0;
  const found = publicOnes.length + othersFound + builtIn.length;
  const counts = demoCountsText({
    builtIn: DEMO_RECIPES.length,
    builtInForNewAccounts: INITIAL_RECIPES.length,
    mine: publications.status === 'ready' ? publications.publications : null,
  });

  return (
    <section className="manage-demo" aria-label="Manage demo">
      <div className="md-title">
        <h2 className="hero-title">Manage demo</h2>
        <p className="hero-subtitle">{counts}</p>
      </div>
      <DemoUpdatePanel manage={manage} categoryOf={categoryOf} onStart={onStart} />
      <label className="md-search">
        <Search size={18} aria-hidden="true" />
        <span className="sr-only">Search all recipes</span>
        <input
          type="search"
          placeholder="Search all recipes"
          autoComplete="off"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>
      <p className="muted-copy md-found" role="status">
        {search && matchesText(found)}
      </p>
      <PublicRecipesSection
        manage={manage}
        found={publicOnes}
        search={search}
        categoryOf={categoryOf}
        onStart={onStart}
      />
      <OtherRecipesSection
        manage={manage}
        found={others}
        total={lists.otherCount}
        search={search}
        onStart={onStart}
      />
      <BuiltInSection manage={manage} lists={lists} search={search} onStart={onStart} />
    </section>
  );
}
