import React, {useEffect, useMemo, useRef} from 'react';
import {flushSync} from 'react-dom';
import {bringText, followText, storeNewPage} from '@/blockeditor/newPageText';
import {domToOffset} from '@/blockeditor/richtext';
import HeldPageCover from '@/components/HeldPageCover';
import {changeNewPage, isNewPage, nameFor, newPage, showNewPage, useNewPage, type NewPage} from '@/lib/newPage';
import {useLastPerson} from '@/lib/person';
import {DEFAULT_PAGE_ICON} from '@/lib/pageIcon';
import {useConfirm, useTranslation} from '@/providers';
import {ArrivingPage, type Arrival} from './arrivingPage';
import ConnectedPageDocument from './ConnectedPageDocument';
import {NewPageStandIn} from './NewPageStandIn';

/** Laid out, so that it is measured right, but not there for anybody yet. */
const WAITING = 'invisible absolute inset-x-0 top-0 h-0 overflow-hidden';

type Cursor = {title: [number, number]} | {block: string; offset: number} | null;

function cursorIn(root: HTMLElement): Cursor {
  const at = document.activeElement;
  if (!at || !root.contains(at)) return null; // they went elsewhere, and stay there
  if (at instanceof HTMLTextAreaElement && at.matches('.ob-page-title')) return {title: [at.selectionStart, at.selectionEnd]};
  const text = at.closest<HTMLElement>('[data-block-text]');
  const selection = document.getSelection();
  const offset = text && selection?.focusNode ? domToOffset(text, selection.focusNode, selection.focusOffset) : null;
  return text ? {block: text.dataset.blockText!, offset: offset ?? 0} : {title: [Infinity, Infinity]};
}

/** Moves title, text and cursor of a new page to its page in the library, in one go. */
function handOver(standIn: NewPage, root: HTMLElement, {doc, page, titleRef, editorRef}: Arrival): void {
  const cursor = cursorIn(root);
  const {title = '', onTitleChange, onIconChange} = page.current;
  const name = nameFor(standIn, title);
  // Both are there for a moment, so that the focus goes from one to the other directly.
  flushSync(() => changeNewPage(standIn.id, {state: 'arrived'}));
  let moved = new Map<string, string>();
  flushSync(() => {
    editorRef.current?.takeIn?.(() => {
      moved = bringText(standIn.doc, doc, name === undefined ? standIn.title : '');
      const block = cursor && 'block' in cursor && moved.get(cursor.block);
      return block ? {blockId: block, offset: cursor.offset} : null;
    });
    followText(standIn.doc, doc, moved);
    if (standIn.icon !== DEFAULT_PAGE_ICON) onIconChange?.(standIn.icon);
    if (cursor && 'title' in cursor) titleRef.current?.takeIn(name ?? title, ...cursor.title);
    else if (name !== undefined && name !== title) onTitleChange?.(name);
    if (cursor && 'block' in cursor && !moved.has(cursor.block)) editorRef.current?.focusStart();
  });
  flushSync(() => standIn.arrive());
}

/** The document in a pane: a page of the library, or a new page that it doesn't have yet. */
export const PaneDocument: React.FC<{pageId: string}> = ({pageId}) => {
  const page = useNewPage(pageId);
  const root = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const {t} = useTranslation();
  const confirm = useConfirm();
  const person = useLastPerson();
  const held = !!page?.by && page.by !== person;

  useEffect(() => isNewPage(pageId) ? showNewPage(pageId, storeNewPage) : undefined, [pageId]);

  const arriving = useMemo(() => ({fail: (error: unknown) => newPage(pageId)?.fail(error), arrive: (arrival: Arrival) => {
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      const now = newPage(pageId);
      if (!now || !root.current || now.state !== 'open') return;
      // Not in the middle of a word from an input method, a press, or a choice from a menu.
      const busy = composing.current || root.current.matches(':active')
        || !!root.current.querySelector('[aria-haspopup][aria-expanded="true"]') || !!document.querySelector('.obe-slash');
      if (busy) timer = setTimeout(look, 50);
      else handOver(now, root.current, arrival);
    };
    timer = setTimeout(look);
    return () => clearTimeout(timer);
  }}), [pageId]);

  if (page && held) {
    const discard = async () => {
      if (await confirm({title: t('unsaved.discardTitle'), description: t('unsaved.discardClose'), confirmText: t('unsaved.discardConfirm'), destructive: true})) page.discard();
    };
    return <HeldPageCover typedBy={page.by!} onDiscard={() => void discard()} />;
  }
  const real = !isNewPage(pageId) ? pageId : page?.state === 'open' || page?.state === 'arrived' ? page.pageId : undefined;
  const waiting = page && page.state !== 'arrived';
  return (
    <div
      className="relative"
      onCompositionStart={page && (() => { composing.current = true; })}
      onCompositionEnd={page && (() => { composing.current = false; })}
    >
      {page && <NewPageStandIn key={page.id} page={page} rootRef={root} className={waiting ? undefined : WAITING} />}
      {real && (
        <div key="page" className={waiting ? WAITING : undefined}>
          <ArrivingPage.Provider value={page ? arriving : null}>
            <ConnectedPageDocument key={real} pageId={real} />
          </ArrivingPage.Provider>
        </div>
      )}
    </div>
  );
};
