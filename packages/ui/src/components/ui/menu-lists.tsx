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

/** What a submenu becomes where there is no room beside the menu: its rows in place of the
 *  menu's, under a Back row. The left arrow goes back too, as in a submenu. */
function MenuList({parts: C, label, width, onLeave, children}: {
  parts: MenuParts;
  label: React.ReactNode;
  /** The width of the rows it replaces, so only the height changes. */
  width?: number;
  onLeave: () => void;
  children: React.ReactNode;
}) {
  const labelId = React.useId();
  const backRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => backRef.current?.focus(), []);
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={MENU_STEP}
      style={{minWidth: width}}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') onLeave();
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
  );
}

interface Lists {
  open: string | null;
  show: (id: string | null) => void;
  width?: number;
  slot: HTMLElement | null;
}
/** Set inside a menu with no room beside it: its submenus show their rows in `slot`. */
export const MenuListsContext = /* @__PURE__ */ React.createContext<Lists | null>(null);

/** Wraps a menu's rows. They stay mounted, only hidden, while one of their lists is shown.
 *  `always` is for a layout that has no room whatever the window's width. */
export function MenuLists({always, children}: {always?: boolean; children: React.ReactNode}) {
  const [narrow] = React.useState(noRoomBeside);
  const [open, setOpen] = React.useState<string | null>(null);
  const [width, setWidth] = React.useState<number>();
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [stepped, setStepped] = React.useState(false);
  const rows = React.useRef<HTMLDivElement>(null);
  if (!narrow && !always) return children;
  const show = (id: string | null) => {
    if (id) setWidth(rows.current?.offsetWidth);
    setStepped(true);
    setOpen(id);
  };
  return (
    <MenuListsContext.Provider value={{open, show, width, slot}}>
      <div ref={rows} hidden={!!open} className={stepped ? MENU_STEP : undefined}>{children}</div>
      <div ref={setSlot} />
    </MenuListsContext.Provider>
  );
}

/** Takes the same trigger and content a submenu has, and draws them as a row and a list. */
export function SubInPlace({parts: C, children}: {parts: MenuParts; children?: React.ReactNode}) {
  const lists = React.useContext(MenuListsContext)!;
  const id = React.useId();
  const row = React.useRef<HTMLDivElement>(null);
  const open = lists.open === id;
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
          lists.show(id);
        }}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.key === 'ArrowRight' && !trigger.disabled) lists.show(id);
        }}
      >
        {trigger.children}
        <ChevronRightIcon aria-hidden className="ml-auto h-4 w-4 text-muted-foreground" />
      </C.Item>
      {open && lists.slot && createPortal(
        <MenuList parts={C} label={<span className={APP_LIST_LABEL}>{trigger.children}</span>} width={lists.width} onLeave={() => lists.show(null)}>
          {/* The submenu's own width would leave the rows short of the panel's edge. */}
          <div className={cn(content.className, APP_LIST_ROWS)}>{content.children}</div>
        </MenuList>,
        lists.slot,
      )}
    </>
  );
}
