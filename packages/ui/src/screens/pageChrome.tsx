import React, {useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef} from 'react';
import type * as Y from 'yjs';
import type {PageSnapshot, StoredPage} from '@book.dev/sdk';
import type {UnsavedText} from '@/blockeditor/unsavedText';
import {SmilePlus, Trash2} from 'lucide-react';
import {useTranslation} from '@/providers';
import {preloadEmojiGrid} from '@/components/emojiGridLoader';
import {IconPicker} from '@/components/IconPicker';
import {PageIcon} from '@/components/PageIcon';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {MENU_WIDTH_MD} from '@/components/ui/menu-components';
import {consumePendingRename, consumePendingTitle, onRenamePageRequest} from '@/lib/pageActions';

/**
 * Shared page-document chrome: the prop contract a page editor speaks to
 * {@link ConnectedPageDocument}, and the {@link PageHeader} (icon + title) that
 * sits above the editing surface. Extracted so the block editor owns it now that
 * the classic EditorJS surface is gone.
 */
export interface PageDocumentProps {
  onSave?: (snap: PageSnapshot, context?: {canSave(): boolean}) => void | Promise<void>;
  onLoad?: () => Promise<PageSnapshot | null>;
  /** Current page title (the page name). Controlled. */
  title?: string;
  /** Called when the title input changes. */
  onTitleChange?: (title: string) => void;
  /** The changes that aren't saved were given up for this page, the title too. Null: the page
   *  can't be opened any more and has to close. */
  onDiscard?: (page: StoredPage | null) => void;
  /** Page icon (emoji). */
  icon?: string;
  /** Called when the icon changes. */
  onIconChange?: (emoji: string) => void;
  /** When provided, enables the delete action in the page menu. */
  onDelete?: () => void;
  /** A newer snapshot pushed from the server to apply live (collaboration). */
  incoming?: {data: PageSnapshot; version: number; replace?: boolean};
  /** Notifies when the title input gains/loses focus (to avoid clobbering it). */
  onTitleActiveChange?: (active: boolean) => void;
  /** Extra content rendered below the editor, in the same content column (e.g.
   *  the database view for a page that hosts a database). */
  footer?: React.ReactNode;
  /** The page being edited — passed to the subpage block so new children nest here. */
  pageId?: string;
  /** True when this page hosts a database (its view renders as the {@link footer}).
   *  The empty editor then drops its tall min-height so the database sits directly
   *  under the header instead of being pushed down by a big gap. */
  hasDatabase?: boolean;
  /** What of this page isn't saved when it is left, and what wasn't when it was left before. */
  unsaved?: UnsavedOnPage;
}

export interface UnsavedOnPage {
  /** Set by the document. Null: they were asked and gave it up. */
  text?: () => {text?: UnsavedText; by: string | null; base: PageSnapshot | null; stuck: boolean; settled(): Promise<unknown>; isStored(): boolean} | null;
  /** The document has loaded, and takes back what is still unsaved. */
  bringBack(doc: Y.Doc): void;
  /** From now on it saves by itself. */
  saves(): void;
}

/** Imperative handle the host uses to hand the caret back from the editor. */
export interface PageTitleHandle {
  /** Focus the title and place the caret at the end (editor → title hand-off). */
  focusEnd(): void;
  /** Take the title that was typed in a new page's stand-in, with its selection. */
  takeIn(title: string, start: number, end: number): void;
}

export const PageHeader: React.FC<{
  title: string;
  icon: string;
  pageId?: string;
  /** Read-only (a viewer who can't write the page): the title + icon lock down. */
  readOnly?: boolean;
  /** Not on screen yet: the page's stand-in has the name "Page title". */
  unnamed?: boolean;
  onTitleChange?: (title: string) => void;
  onIconChange?: (emoji: string) => void;
  onTitleActiveChange?: (active: boolean) => void;
  /** Hand the caret down to the editor (Enter, or ↓ on the title's last line). */
  onLeaveToEditor?: () => void;
  /** Lets the host (BlockPageDocument) drive focus back here from the editor. */
  focusRef?: React.Ref<PageTitleHandle>;
}> = ({title, icon, pageId, readOnly = false, unnamed = false, onTitleChange, onIconChange, onTitleActiveChange, onLeaveToEditor, focusRef}) => {
  const {t} = useTranslation();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const iconButtonId = React.useId();
  const iconPickerWrapRef = useRef<HTMLSpanElement>(null);

  const openIconPicker = useCallback(() => {
    iconPickerWrapRef.current?.querySelector('button')?.click();
  }, []);
  const removeIcon = useCallback(() => onIconChange?.(''), [onIconChange]);

  useImperativeHandle(focusRef, () => ({
    focusEnd() {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    },
    takeIn(next, start, end) {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      // Like typing, so that the browser can undo it.
      el.select();
      if (el.value !== next && !(document.execCommand?.('insertText', false, next) && el.value === next)) changeRef.current?.(next);
      place.current = [start, end];
      el.setSelectionRange(start, end);
    },
  }), []);
  // React writes the title after that, which would leave the caret at its end.
  const place = useRef<[number, number] | null>(null);
  const changeRef = useRef(onTitleChange);
  changeRef.current = onTitleChange;
  useLayoutEffect(() => {
    if (place.current && document.activeElement === inputRef.current) inputRef.current?.setSelectionRange(...place.current);
    place.current = null;
  }, [title]);

  // Auto-grow the title textarea to its content (it never scrolls).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [title]);

  // A page from a template opens with its title selected. Its name can arrive after that, so
  // it is selected again until the person does something.
  const selecting = useRef(false);
  const settled = () => { selecting.current = false; };
  const select = () => {
    const el = inputRef.current;
    if (el && selecting.current && document.activeElement === el) el.select();
  };
  useLayoutEffect(select, [title]);
  useEffect(() => {
    if (!pageId || readOnly) return;
    // Not before the dialog with the templates lets go of the focus.
    const timer = setTimeout(() => {
      if (!consumePendingTitle(pageId)) return;
      selecting.current = true;
      inputRef.current?.focus();
      select();
    });
    return () => clearTimeout(timer);
  }, [pageId, readOnly]);

  // "Rename" from a menu focuses + selects this title field. Handle both a
  // request fired while we're already mounted, and one queued just before a
  // page switch mounted this header (claimed via consumePendingRename).
  useEffect(() => {
    if (!pageId) return;
    const focusTitle = () => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.select();
    };
    // The focus can land LATE (the document loads async): if the user is
    // already typing somewhere — an input, the editor, an open dropdown's
    // field — stealing focus would also dismiss whatever they had open. Yield
    // to any text-entry surface; the explicit Rename request below stays
    // unconditional (deliberate user intent).
    if (consumePendingRename(pageId)) {
      const active = document.activeElement as HTMLElement | null;
      const busy = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable);
      if (!busy) focusTitle();
    }
    return onRenamePageRequest((id) => {
      if (id === pageId) focusTitle();
    });
  }, [pageId]);

  return (
    <div className="pt-2 pb-1">
      {readOnly ? (
        <span
          className="-ml-1 mb-1 inline-flex h-[68px] w-[68px] items-center justify-center rounded-lg text-[3.5rem] leading-none"
          aria-hidden
        >
          <PageIcon value={icon} fallback="📄" />
        </span>
      ) : (
        <ContextMenu onOpenChange={(open) => { if (open) preloadEmojiGrid(); }}>
          <ContextMenuTrigger asChild onContextMenu={(event) => event.stopPropagation()}>
            <span ref={iconPickerWrapRef} className="contents">
              <IconPicker
                id={iconButtonId}
                value={icon}
                onPick={(emoji) => onIconChange?.(emoji)}
                ariaLabel={t('page.changeIcon')}
                className="-ml-1 mb-1 inline-flex h-[68px] w-[68px] items-center justify-center rounded-lg text-[3.5rem] leading-none transition-colors hover:bg-hover"
              />
            </span>
          </ContextMenuTrigger>
          <ContextMenuContent className={MENU_WIDTH_MD}>
            <ContextMenuItem onSelectAfterClose={openIconPicker}>
              <SmilePlus className="mr-2 h-3.5 w-3.5" /> {t('page.changeIconMenu')}
            </ContextMenuItem>
            <ContextMenuItem onSelect={removeIcon}>
              <Trash2 className="mr-2 h-3.5 w-3.5" /> {t('page.removeIcon')}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      )}
      {/* A textarea (not an input) so long titles wrap instead of clipping;
          auto-grown to fit, Enter commits rather than inserting a newline. */}
      <textarea
        ref={inputRef}
        rows={1}
        readOnly={readOnly}
        className="ob-page-title w-full resize-none overflow-hidden bg-transparent text-[2.5rem] font-bold leading-tight tracking-tight outline-hidden placeholder:text-placeholder-foreground"
        value={title}
        placeholder={readOnly ? '' : t('common.untitled')}
        onChange={(e) => onTitleChange?.(e.target.value)}
        onPointerDown={settled}
        onKeyDown={(e) => {
          settled();
          // A read-only title is still focusable; never hand off from it (the
          // editor guards too, but don't even invoke the handoff for a viewer).
          if (readOnly) return;
          // Enter, or ↓ from the title's last line, hands the caret to the
          // editor below (one continuous caret surface) instead of just
          // blurring — the title and the body read as a single document.
          if (e.key === 'Enter') {
            e.preventDefault();
            onLeaveToEditor?.();
          } else if (e.key === 'ArrowDown' && !e.shiftKey && caretOnLastLine(e.currentTarget)) {
            // Plain ↓ on the last line hands off; Shift+↓ extends the textarea
            // selection (let the browser own it) instead of leaving the title.
            e.preventDefault();
            onLeaveToEditor?.();
          }
        }}
        onFocus={() => onTitleActiveChange?.(true)}
        onBlur={() => {
          settled();
          onTitleActiveChange?.(false);
        }}
        aria-label={unnamed ? undefined : t('page.titleLabel')}
      />
    </div>
  );
};

/**
 * Whether a collapsed caret sits on the textarea's last visual line — so ↓ has
 * nowhere to go inside the title and should hand off to the editor. Textareas
 * expose no caret rect, so the wrapped text up to the caret is measured in a
 * mirror div and its top compared against the full height (the title holds no
 * newlines — Enter leaves — but a long title still soft-wraps).
 */
function caretOnLastLine(el: HTMLTextAreaElement): boolean {
  if (el.selectionStart !== el.selectionEnd) return false; // a range, not a caret
  if (el.selectionStart >= el.value.length) return true; // caret at the very end
  const cs = getComputedStyle(el);
  const mirror = document.createElement('div');
  for (const prop of ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'padding', 'boxSizing'] as const) {
    mirror.style[prop] = cs[prop];
  }
  mirror.style.position = 'absolute';
  mirror.style.top = '0';
  mirror.style.left = '-99999px';
  mirror.style.visibility = 'hidden';
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.wordWrap = 'break-word';
  mirror.style.width = `${el.clientWidth}px`;
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.append(
    document.createTextNode(el.value.slice(0, el.selectionStart)),
    marker,
    document.createTextNode(el.value.slice(el.selectionStart) || '\u200b'),
  );
  document.body.appendChild(mirror);
  const lineHeight = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3 || 24;
  const onLast = marker.offsetTop > mirror.scrollHeight - lineHeight * 1.5;
  mirror.remove();
  return onLast;
}
