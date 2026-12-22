import { APP_VIEWS, VIEW_NAMES, type AppView } from '../hooks/useAppView';
import '../viewNav.css';

interface ViewNavProps {
  view: AppView;
  onChange: (view: AppView) => void;
}

/** The row under the header that switches between the recipes, the meal plan and the shopping list. */
export function ViewNav({ view, onChange }: ViewNavProps) {
  return (
    <nav className="view-nav" aria-label="Views">
      {APP_VIEWS.map((name) => (
        <button key={name} type="button" aria-current={name === view ? 'page' : undefined} onClick={() => onChange(name)}>
          {VIEW_NAMES[name]}
        </button>
      ))}
    </nav>
  );
}
