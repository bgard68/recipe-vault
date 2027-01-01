import { Copy, StickyNote, UserPlus } from 'lucide-react';
import { useId } from 'react';
import type { DemoRow } from '../utils/demoRows';
import { newAccountsText, stateText } from '../utils/demoRowText';
import { DemoSwitch } from './DemoSwitch';
import { ManageRow } from './ManageRow';
import { MoreActionsMenu, type MenuAction } from './MoreActionsMenu';

/** Of the switch of a row, for the focus after an action. */
export const switchId = (row: Pick<DemoRow, 'key'>): string => `md-switch-${row.key}`;

/** The row's More button, on the page now; none where there is nothing in it. */
export const moreButtonOf = (row: Pick<DemoRow, 'key'>): HTMLElement | null | undefined =>
  document.getElementById(switchId(row))?.closest('.md-controls')?.querySelector<HTMLElement>('[aria-haspopup="menu"]');

/** What can be done with one recipe of the list. */
export interface DemoRowActions {
  onSwitch: (row: DemoRow, on: boolean) => void;
  /** Update and Look: with notes or a photo to look at, it asks first. */
  onUpdate: (row: DemoRow) => void;
  onNewAccounts: (row: DemoRow, give: boolean) => void;
  onOptions: (row: DemoRow) => void;
  onCopy: (row: DemoRow) => void;
}

interface DemoListRowProps {
  row: DemoRow;
  actions: DemoRowActions;
  /** An action runs on this recipe. */
  working: boolean;
  /** An action runs, here or elsewhere: one at a time. */
  busy: boolean;
  /** Why the last action on it failed. */
  failure: string | undefined;
}

/** Empty for one of the app's recipes whose name the owner has already: there is nothing more to do with it. */
function menuOf(row: DemoRow, { onNewAccounts, onOptions, onCopy }: DemoRowActions, disabled: boolean): MenuAction[] {
  if (row.canCopy) return [{ label: 'Copy to my recipes', icon: Copy, disabled, onSelect: () => onCopy(row) }];
  if (!row.isOwn) return [];
  const give: MenuAction = {
    label: newAccountsText(row),
    icon: UserPlus,
    disabled,
    onSelect: () => onNewAccounts(row, !row.forNewAccounts),
  };
  if (!row.hasOptions) return [give];
  return [give, { label: 'Notes and photo…', icon: StickyNote, disabled, onSelect: () => onOptions(row) }];
}

/** One recipe of "Manage demo": its photo, title and state, and the switch that puts it in the demo. */
export function DemoListRow({ row, actions, working, busy, failure }: DemoListRowProps) {
  const stateId = useId();
  const { title } = row.recipe;
  const verb = row.edit === 'look' ? 'Look' : 'Update';
  const state = working ? 'Saving…' : stateText(row);
  const menu = menuOf(row, actions, busy);
  return (
    <ManageRow
      recipe={row.recipe}
      note={
        <span id={stateId}>
          {failure !== undefined && !working ? (
            <span className="md-bad" role="alert">
              {failure}
            </span>
          ) : (
            state
          )}
        </span>
      }
    >
      <div className="md-controls">
        {row.edit !== 'none' && (
          <button
            type="button"
            className="md-quiet"
            aria-label={row.edit === 'look' ? `Look at ${title}` : `Update ${title}`}
            disabled={busy}
            onClick={() => actions.onUpdate(row)}
          >
            {verb}
          </button>
        )}
        <DemoSwitch
          id={switchId(row)}
          name={`${title}, in the demo`}
          describedBy={stateId}
          isOn={row.inDemo}
          disabled={busy}
          onSwitch={(on) => actions.onSwitch(row, on)}
        />
        {menu.length > 0 && <MoreActionsMenu name={`More for ${title}`} actions={menu} />}
      </div>
    </ManageRow>
  );
}
