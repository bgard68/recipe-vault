import { Search } from 'lucide-react';
import { useRef, useState } from 'react';
import { useDemoRows } from '../hooks/useDemoRows';
import { useFocusAfter } from '../hooks/useFocusAfter';
import type { ManageDemo } from '../hooks/useManageDemo';
import '../manageDemo.css';
import type { Recipe } from '../types/recipe';
import { findRows, type DemoRow } from '../utils/demoRows';
import { inDemoText, notLoadedText, updatingText, type NoticeText } from '../utils/demoRowText';
import { matchesText } from '../utils/sharedMessages';
import { DemoList, DemoListLoading } from './DemoList';
import { moreButtonOf, switchId } from './DemoListRow';
import { DemoNotice, resultText } from './DemoNotice';
import { NotLoaded } from './NotLoaded';
import { SameNamesNotice } from './SameNamesNotice';

const RETRY_ID = 'md-retry';

interface ManageDemoViewProps {
  manage: ManageDemo;
  recipes: Recipe[];
}

/** The owner's page for what the demo shows: every recipe, each with the switch that puts it there. */
export function ManageDemoView({ manage, recipes }: ManageDemoViewProps) {
  const { publications, adding, ownList, demo } = manage;
  const [typed, setTyped] = useState('');
  const search = typed.trim();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const state = useDemoRows({
    recipes,
    ownList,
    demo: publications,
    publications: publications.publications,
    links: demo.builtIns,
  });
  const rows = state.status === 'ready' ? state.rows : [];
  const busy = publications.busy || adding.adding;
  // The focus belongs in the question until that closes. A new copy takes the place of the app's recipe only
  // once it is linked: until then the row can be without the button that was pressed.
  const onStart = useFocusAfter(
    busy || publications.linking || state.status === 'loading' || demo.question.recipe !== null
  );
  /** What the last copying came to has been read: the owner has gone on to something else. */
  const [isNoteOld, setIsNoteOld] = useState(false);
  if (adding.adding && isNoteOld) setIsNoteOld(false);

  /** For an action on one recipe: its switch is there before and after, whatever else of its row goes. */
  const onRow = (row: DemoRow, act: () => Promise<void> | void) => {
    onStart(() => document.getElementById(switchId(row)) ?? headingRef.current);
    setIsNoteOld(true);
    void act();
  };
  const onCopy = (row: DemoRow) => {
    onRow(row, () => demo.copy(row.id));
    // It was pressed in More, which the copy has as well.
    onStart(() => moreButtonOf(row) ?? document.getElementById(switchId(row)) ?? headingRef.current);
  };
  /** For one on several, which can take away the button that started it. */
  const onSeveral = (act: () => Promise<void>) => {
    onStart(() => headingRef.current);
    setIsNoteOld(true);
    void act();
  };
  const targetOf = ({ isOwn, recipe, builtIn }: DemoRow) => ({
    recipe: isOwn ? recipe : undefined,
    builtInId: builtIn?.id,
  });
  const tryAgain = () => {
    onStart(() => document.getElementById(RETRY_ID) ?? headingRef.current);
    if (ownList.status === 'failed') manage.reloadOwnList();
    if (publications.status !== 'loading' && !demo.builtIns) publications.reload();
  };

  let status = '';
  if (state.status === 'loading') status = 'Loading your recipes…';
  else if (state.status === 'ready' && search) status = matchesText(findRows(rows, search).length);

  // The notice shows these already, but is not read out by itself.
  let notice: NoticeText | null = resultText(rows, demo.updated, demo.failures);
  if (publications.progress) {
    const { done, total, title } = publications.progress;
    notice = updatingText(done, total, title);
  }
  const spoken = notice && `${notice.heading} ${notice.detail ?? ''}`.trim();

  return (
    <section className="manage-demo" aria-label="Manage demo">
      <div className="md-title">
        <h2 className="hero-title" ref={headingRef} tabIndex={-1}>
          Manage demo
        </h2>
        {state.status === 'ready' && (
          <p className="hero-subtitle">{inDemoText(rows.filter(({ inDemo }) => inDemo).length)}</p>
        )}
      </div>
      {state.status === 'ready' && (
        <>
          <DemoNotice
            rows={rows}
            progress={publications.progress}
            result={demo.updated}
            failures={demo.failures}
            busy={busy}
            onUpdateAll={() => onSeveral(demo.updateAll)}
          >
            <SameNamesNotice
              titles={demo.offers.map(({ title }) => title)}
              busy={busy}
              onUseMine={() => onSeveral(() => demo.takeMine(demo.offers))}
              onKeepBoth={() => onSeveral(() => demo.keepBoth(demo.offers))}
            />
          </DemoNotice>
          <label className="md-search">
            <Search size={18} aria-hidden="true" />
            <span className="sr-only">Search all recipes</span>
            <input
              type="search"
              placeholder="Search all recipes"
              autoComplete="off"
              value={typed}
              onChange={(e) => {
                setTyped(e.target.value);
                setIsNoteOld(true);
              }}
            />
          </label>
        </>
      )}
      {/* Always in the page, or a screen reader may miss its text. */}
      <div className="muted-copy md-found" role="status">
        {status && <p>{status}</p>}
        {/* The number is only for the eye: read out at every photo it would never stop. */}
        {adding.progress && <p aria-hidden="true">{adding.progress}</p>}
        {adding.note && !isNoteOld && <p className={adding.progress ? 'sr-only' : undefined}>{adding.note}</p>}
        {spoken && <p className="sr-only">{spoken}</p>}
      </div>
      {state.status === 'loading' && <DemoListLoading />}
      {state.status === 'failed' && <NotLoaded id={RETRY_ID} text={notLoadedText(state.problem)} onRetry={tryAgain} />}
      {state.status === 'ready' && (
        <DemoList
          rows={rows}
          search={search}
          actions={{
            onSwitch: (row, on) => onRow(row, () => (on ? demo.turnOn : demo.turnOff)(targetOf(row))),
            onUpdate: (row) => onRow(row, () => demo.update(row.id)),
            onNewAccounts: (row, give) => onRow(row, () => demo.setForNewAccounts(targetOf(row), give)),
            onOptions: (row) => onRow(row, () => demo.openOptions(row.id)),
            onCopy,
          }}
          onCopyAll={() => onSeveral(() => demo.copy())}
          working={demo.working}
          busy={busy}
          failures={demo.failures}
        />
      )}
    </section>
  );
}
