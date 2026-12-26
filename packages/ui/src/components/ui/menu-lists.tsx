import * as React from 'react';
import {createPortal} from 'react-dom';
import {ChevronRightIcon} from '@radix-ui/react-icons';
import {ChevronLeft} from 'lucide-react';
import {t} from '@/i18n';
import {MENU_STEP} from '@/screens/page-app-classes';
import {cn} from '@/lib/utils';
import {APP_LIST_LABEL, APP_LIST_ROWS} from './menu-app-classes';

/** The shell's own limit: below this a menu has no sure room beside it for a submenu. */
export const NARROW_WINDOW = 768;
const noRoomBeside = (): boolean =>
  window.innerWidth < NARROW_WINDOW && !!window.matchMedia?.('(pointer: coarse)').matches;

/** The pieces of one Radix menu family. */
export interface MenuParts {
  Item: React.ElementType;
  Separator: React.ElementType;
  Label: React.ElementType;
  SubTrigger: React.ElementType;
  SubContent: React.ElementType;
}

const CoveredContext = /* @__PURE__ */ React.createContext(false);
/** Wraps one menu item. Covered rows stay mounted, so each is disabled while covered: Radix
 *  then passes over it when you type to find a row or press the arrow keys. */
export function Coverable({children}: {children: React.ReactElement<{disabled?: boolean}>}) {
  return React.useContext(CoveredContext) ? React.cloneElement(children, {disabled: true}) : children;
}

/** What a submenu becomes where there is no room beside the menu: its rows in place of the
 *  menu's, under a Back row. The left arrow goes back too, as in a submenu. */
function MenuList({parts: C, label, width, covered, onLeave, children}: {
  parts: MenuParts;
  label: React.ReactNode;
  /** The width of the rows it replaces, so only the height changes. */
  width?: number;
  /** A list opened from this one has taken its place. */
  covered: boolean;
  onLeave: () => void;
  children: React.ReactNode;
}) {
  const labelId = React.useId();
  const backRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => backRef.current?.focus(), []);
  return (
    <CoveredContext.Provider value={covered}>
      <div
        role="group"
        aria-labelledby={labelId}
        hidden={covered}
        className={MENU_STEP}
        style={{minWidth: width}}
        onKeyDown={(e) => {
          // The keys of a list opened from this one arrive here too.
          if (e.key === 'ArrowLeft' && !covered) onLeave();
        }}
      >
        <C.Item
          ref={backRef}
          onSelect={(e: Event) => {
            e.preventDefault();
            onLeave();
          }}
        >
          <ChevronLeft className="mr-2 h-4 w-4" />
          {t('nav.back')}
        </C.Item>
        <C.Separator />
        <C.Label id={labelId}>{label}</C.Label>
        {children}
      </div>
    </CoveredContext.Provider>
  );
}

interface Lists {
  /** The open lists, each opened from the one before; the last is the one shown. */
  path: string[];
  open: (id: string) => void;
  back: () => void;
  width?: number;
  slot: HTMLElement | null;
}
/** Set inside a menu with no room beside it: its submenus show their rows in `slot`. */
export const MenuListsContext = /* @__PURE__ */ React.createContext<Lists | null>(null);

/** Wraps a menu's rows. They stay mounted, only hidden, while one of their lists is shown.
 *  `always` is for a layout that has no room whatever the window's width.
 *  The rows get a wrapper here, so a menu that lays its items out as a grid on its own
 *  content would drop to one column on phones; put the grid on an element inside it. */
export function MenuLists({always, children}: {always?: boolean; children: React.ReactNode}) {
  const [narrow] = React.useState(noRoomBeside);
  const [path, setPath] = React.useState<string[]>([]);
  const [width, setWidth] = React.useState<number>();
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [stepped, setStepped] = React.useState(false);
  const rows = React.useRef<HTMLDivElement>(null);
  if (!narrow && !always) return children;
  const covered = path.length > 0;
  const lists: Lists = {
    path, width, slot,
    open: (id) => {
      setWidth((covered ? slot : rows.current)?.offsetWidth);
      setStepped(true);
      setPath([...path, id]);
    },
    back: () => setPath(path.slice(0, -1)),
  };
  return (
    <MenuListsContext.Provider value={lists}>
      <CoveredContext.Provider value={covered}>
        <div ref={rows} hidden={covered} className={stepped ? MENU_STEP : undefined}>{children}</div>
      </CoveredContext.Provider>
      <div ref={setSlot} />
    </MenuListsContext.Provider>
  );
}

/** Takes the same trigger and content a submenu has, and draws them as a row and a list. */
export function SubInPlace({parts: C, children}: {parts: MenuParts; children?: React.ReactNode}) {
  const lists = React.useContext(MenuListsContext)!;
  const id = React.useId();
  const row = React.useRef<HTMLDivElement>(null);
  const open = lists.path.includes(id);
  const wasOpen = React.useRef(false);
  React.useLayoutEffect(() => {
    if (wasOpen.current && !open) row.current?.focus();
    wasOpen.current = open;
  }, [open]);
  const pieces = React.Children.toArray(children) as React.ReactElement<{
    children?: React.ReactNode; className?: string; disabled?: boolean; inset?: boolean; title?: string;
  }>[];
  const trigger = pieces.find((piece) => piece.type === C.SubTrigger)!.props;
  const content = pieces.find((piece) => piece.type === C.SubContent)!.props;
  return (
    <>
      <C.Item
        ref={row}
        inset={trigger.inset}
        disabled={trigger.disabled}
        title={trigger.title}
        className={trigger.className}
        onSelect={(event: Event) => {
          event.preventDefault(); // stay open: the list replaces these rows
          lists.open(id);
        }}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.key === 'ArrowRight' && !trigger.disabled) lists.open(id);
        }}
      >
        {trigger.children}
        <ChevronRightIcon aria-hidden className="ml-auto h-4 w-4 text-muted-foreground" />
      </C.Item>
      {open && lists.slot && createPortal(
        <MenuList parts={C} label={<span className={APP_LIST_LABEL}>{trigger.children}</span>} width={lists.width} covered={lists.path[lists.path.length - 1] !== id} onLeave={lists.back}>
          {/* The submenu's own width would leave the rows short of the panel's edge. */}
          <div className={cn(content.className, APP_LIST_ROWS)}>{content.children}</div>
        </MenuList>,
        lists.slot,
      )}
    </>
  );
}
