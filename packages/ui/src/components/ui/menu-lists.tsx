import * as React from 'react';
import {ChevronLeft} from 'lucide-react';
import {useTranslation} from '@/providers';
import {MENU_STEP} from '@/screens/page-app-classes';

/** The shell's own limit: below this a menu has no sure room beside it for a submenu. */
export const NARROW_WINDOW = 768;
export const noRoomBeside = (): boolean =>
  window.innerWidth < NARROW_WINDOW && !!window.matchMedia?.('(pointer: coarse)').matches;

/** What a submenu becomes where there is no room beside the menu: its rows in place of the
 *  menu's, under a Back row. The left arrow goes back too, as in a submenu. */
export function MenuList({parts: C, label, width, onLeave, children}: {
  parts: {Item: React.ElementType; Separator: React.ElementType; Label: React.ElementType};
  label: React.ReactNode;
  /** The width of the rows it replaces, so only the height changes. */
  width?: number;
  onLeave: () => void;
  children: React.ReactNode;
}) {
  const {t} = useTranslation();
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

/** Wraps a menu's rows. They stay mounted, only hidden, while one of their lists is shown. */
export function MenuLists({children}: {children: React.ReactNode}) {
  const [narrow] = React.useState(noRoomBeside);
  const [open, setOpen] = React.useState<string | null>(null);
  const [width, setWidth] = React.useState<number>();
  const [slot, setSlot] = React.useState<HTMLElement | null>(null);
  const [stepped, setStepped] = React.useState(false);
  const rows = React.useRef<HTMLDivElement>(null);
  if (!narrow) return children;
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
