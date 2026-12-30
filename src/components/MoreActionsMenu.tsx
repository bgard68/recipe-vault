import { MoreHorizontal, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useBackStep } from '../hooks/useBackStep';
import '../moreActionsMenu.css';

export interface MenuAction {
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
  disabled?: boolean;
}

/** Which item each key goes to, from the current one; both arrows go round at the ends. */
const KEY_TARGETS = new Map<string, (index: number, count: number) => number>([
  ['ArrowDown', (index, count) => (index + 1) % count],
  ['ArrowUp', (index, count) => (index <= 0 ? count : index) - 1],
  ['Home', () => 0],
  ['End', (_index, count) => count - 1],
]);

interface MoreActionsMenuProps {
  actions: MenuAction[];
  /** Shown on the button beside the icon, and then its name too. */
  text?: string;
  /** What the button and the menu are called, where a page has more than one. */
  name?: string;
}

/** The "More actions" button and its menu. */
export function MoreActionsMenu({ actions, text, name = 'More actions' }: MoreActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // A disabled item cannot take focus, so the keys pass it by.
  const enabledItems = () =>
    Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []);

  useEffect(() => {
    if (!open) return;
    enabledItems()[0]?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (e.target instanceof Node && rootRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    // Wider than this the stylesheet shows the actions as buttons and hides the menu.
    const narrow = window.matchMedia('(max-width: 720px)');
    const onWidthChange = () => {
      if (!narrow.matches) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    narrow.addEventListener('change', onWidthChange);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      narrow.removeEventListener('change', onWidthChange);
    };
  }, [open]);

  /** Focus goes first, while the focused item is still on the page. */
  const closeToButton = () => {
    buttonRef.current?.focus();
    setOpen(false);
  };
  useBackStep(closeToButton, open);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && e.repeat) {
      // Focus goes from the button to the first item and back, so a held Enter key would open
      // the menu and choose that item again and again.
      e.preventDefault();
      return;
    }
    if (!open) return;
    if (e.key === 'Escape') {
      // The recipe window closes on an Escape that reaches `document`; this one is the menu's.
      e.stopPropagation();
      closeToButton();
      return;
    }
    if (e.key === 'Tab') {
      // Not prevented: the browser goes on from the More button.
      closeToButton();
      return;
    }
    const target = KEY_TARGETS.get(e.key);
    const items = enabledItems();
    if (!target || items.length === 0) return;
    e.preventDefault();
    const current = items.findIndex((item) => item === document.activeElement);
    items[target(current, items.length)].focus();
  };

  return (
    <div className="more-menu" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        type="button"
        className={text ? 'btn btn-secondary' : 'icon-btn'}
        ref={buttonRef}
        aria-label={text ? undefined : name}
        title={text ? undefined : name}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontal size={18} />
        {text}
      </button>
      {open && (
        // Focusable, so that a click on its padding or a disabled item leaves focus in the menu,
        // where Escape is heard, and not on the recipe window behind it.
        <div className="more-menu-list" role="menu" tabIndex={-1} aria-label={name} ref={menuRef}>
          {actions.map(({ label, icon: Icon, onSelect, disabled }) => (
            <button
              key={label}
              type="button"
              role="menuitem"
              tabIndex={-1}
              className="more-menu-item"
              disabled={disabled}
              onClick={() => {
                // Before the action: a dialog it opens gives focus back to where it was.
                closeToButton();
                onSelect();
              }}
            >
              <Icon size={18} />
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
