import React, {useCallback, useEffect, useLayoutEffect, useRef} from 'react';
import {BlockEditor, type BlockEditorHandle} from '@/blockeditor/BlockEditor';
import {Button} from '@/components/ui/button';
import {HEADER_TOOLS} from './page-app-classes';
import {changeNewPage, hasContent, type NewPage} from '@/lib/newPage';
import {cn} from '@/lib/utils';
import {usePreferences, useTranslation} from '@/providers';
import {PageFrame, pageColumnClass} from './PageFrame';
import {PageHeader, type PageTitleHandle} from './pageChrome';

/** A new page until the library has it: the same title and editor as on any page. */
export const NewPageStandIn: React.FC<{page: NewPage; rootRef: React.RefObject<HTMLDivElement | null>; className?: string}> = ({page, rootRef, className}) => {
  const {t} = useTranslation();
  const {preferences} = usePreferences();
  const titleRef = useRef<PageTitleHandle>(null);
  const editorRef = useRef<BlockEditorHandle>(null);
  const toTitle = useCallback(() => titleRef.current?.focusEnd(), []);
  const toText = useCallback(() => editorRef.current?.focusStart(), []);
  const {id, database, title, icon, doc, state} = page;
  const readOnly = state === 'storing';

  // At once, or the next key would still go to the button. A menu or dialog that made the page can
  // take the cursor back until it has closed, so once more after that.
  useLayoutEffect(() => {
    const take = () => { if (!rootRef.current?.contains(document.activeElement)) toTitle(); };
    take();
    const timer = setTimeout(take);
    return () => clearTimeout(timer);
  }, [rootRef, toTitle]);

  const latest = useRef(page);
  latest.current = page;
  useEffect(() => {
    const protect = (event: BeforeUnloadEvent) => {
      if (!hasContent(latest.current)) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, []);

  return (
    <div ref={rootRef} data-new-page={state} className={className}>
      <PageFrame
        className={cn(readOnly && 'obe-readonly')}
        columnClass={pageColumnClass(database, database)}
        hasDatabase={database}
        tools={<div className={cn('h-8', HEADER_TOOLS)} />}
        title={(
          <PageHeader
            title={title}
            icon={icon}
            readOnly={readOnly}
            onTitleChange={(next) => changeNewPage(id, {title: next})}
            onIconChange={(next) => changeNewPage(id, {icon: next})}
            focusRef={titleRef}
            onLeaveToEditor={toText}
          />
        )}
        notice={state === 'failed' && (
          <div role="alert" className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-border py-2 pl-3 pr-2 text-sm">
            <span className="w-60 min-w-0 grow">{t('unsaved.newPageText')}</span>
            <Button size="sm" variant="secondary" className="ml-auto shrink-0" onClick={page.make}>{t('unsaved.tryAgain')}</Button>
          </div>
        )}
        text={(
          <BlockEditor
            doc={doc}
            readOnly={readOnly}
            ariaLabel={title || 'Page content'}
            fullWidth={database}
            compact={database}
            spellcheck={preferences.general.spellcheck}
            focusRef={editorRef}
            onLeaveToTitle={toTitle}
          />
        )}
      />
    </div>
  );
};
