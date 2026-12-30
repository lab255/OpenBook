import {forgetCursor} from '@/components/ui/cursor-return';
import {touchPointer} from '@/components/ui/dialog-focus';
import {isComposing} from '@/lib/composing';

/**
 * A new page takes the cursor in its title. Until it is open, the keys typed are kept for the
 * title: none acts on the page that is still there, and Enter or Space doesn't press the button
 * that made the page a second time.
 *
 * Whoever goes elsewhere meanwhile keeps the cursor there. What they typed still becomes the
 * title, as no other place has it.
 */
interface NewPage {
  id?: string;
  /** What the page was called when it was made. */
  name: string;
  typed: string;
  /** The page came with a title, which typing replaces. */
  select: boolean;
  /** The person went elsewhere. */
  left: boolean;
  leave: () => void;
}

/** After this long, whoever is typing means something else. */
const PATIENCE_MS = 10_000;
const OPEN_DIALOG = '[role="dialog"][data-state="open"]';
const coming: NewPage[] = [];
const drop = (page: NewPage): void => {
  page.leave();
  coming.splice(coming.indexOf(page), 1);
};

function expect(select: boolean): NewPage {
  for (const page of coming) page.leave();
  const from = document.querySelector(OPEN_DIALOG); // such as the template gallery
  const onKey = (event: KeyboardEvent): void => {
    const dialog = event.target instanceof Element ? event.target.closest(OPEN_DIALOG) : null;
    if (event.key === 'Escape' || (dialog && dialog !== from)) return page.leave();
    // Windows sends AltGr, which types characters such as @, as Ctrl+Alt.
    const command = (event.metaKey || event.ctrlKey) && !event.getModifierState('AltGraph');
    if (command || /^F\d/.test(event.key) || isComposing(event)) return;
    if (event.key === 'Backspace') page.typed = [...page.typed].slice(0, -1).join('');
    else if ([...event.key].length === 1) page.typed = (page.typed + event.key).trimStart();
    event.preventDefault();
    event.stopPropagation();
  };
  const page: NewPage = {
    name: '', typed: '', select, left: false,
    leave: () => {
      page.left = true;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', page.leave, true);
      clearTimeout(timer);
    },
  };
  const timer = setTimeout(page.leave, PATIENCE_MS);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('pointerdown', page.leave, true);
  coming.push(page);
  return page;
}

/** Makes a page that is opened next, and gives its title the cursor. */
export async function forTitle<T extends string | {id: string; name?: string | null}>(make: () => Promise<T>, {select = false} = {}): Promise<T> {
  const page = expect(select);
  // Shortcuts such as paste, and input methods, find no text to change either. On a touch
  // screen this would take the keyboard away.
  let blurred: HTMLElement | null = null;
  if (!touchPointer()) {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !focused.closest(OPEN_DIALOG)) blurred = focused;
    blurred?.blur();
    forgetCursor();
  }
  try {
    const made = await make();
    if (typeof made === 'string') page.id = made;
    else [page.id, page.name] = [made.id, made.name ?? ''];
    return made;
  } catch (error) {
    if (!page.left && document.activeElement === document.body) blurred?.focus({preventScroll: true});
    drop(page);
    throw error;
  }
}

/** For the title of `pageId`, now `title`: what to do if this is a new page, once. */
export function takeNewPage(pageId: string, title: string): Pick<NewPage, 'typed' | 'select' | 'left'> | null {
  const page = coming.find((one) => one.id === pageId);
  if (!page) return null;
  const {select, left} = page;
  drop(page);
  // It can be opened much later, and have been given another name by then.
  return {typed: left && title !== page.name ? '' : page.typed, select, left};
}
