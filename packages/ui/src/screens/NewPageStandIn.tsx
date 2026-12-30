import React, {useCallback, useLayoutEffect, useRef} from 'react';
import {Trash2} from 'lucide-react';
import {BlockEditor, type BlockEditorHandle} from '@/blockeditor/BlockEditor';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/ui/icon-button';
import {HEADER_TOOLS} from './page-app-classes';
import {changeNewPage, type NewPage} from '@/lib/newPage';
import {cn} from '@/lib/utils';
import {useConfirm, usePreferences, useTranslation} from '@/providers';
import {PageFrame, pageColumnClass} from './PageFrame';
import {PageHeader, type PageTitleHandle} from './pageChrome';

/** A new page until the library has it: the same title and editor as on any page. */
export const NewPageStandIn: React.FC<{page: NewPage; rootRef: React.RefObject<HTMLDivElement | null>; className?: string}> = ({page, rootRef, className}) => {
  const {t} = useTranslation();
  const {preferences} = usePreferences();
  const confirm = useConfirm();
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

  const discard = async () => {
    if (await confirm({title: t('unsaved.discardTitle'), description: t('unsaved.discardClose'), confirmText: t('unsaved.discardConfirm'), destructive: true})) page.discard();
  };

  return (
    <div ref={rootRef} data-new-page={state} className={className}>
      <PageFrame
        className={cn(readOnly && 'obe-readonly')}
        columnClass={pageColumnClass(database, database)}
        hasDatabase={database}
        // In the row that is empty until the page is there, so that nothing moves.
        tools={(
          <div className={cn('flex h-8 min-w-0 flex-1 items-end', state !== 'failed' && HEADER_TOOLS)}>
            {state === 'failed' && (
              <div role="alert" className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground">
                <span className="min-w-0 flex-1 pr-2">{t('unsaved.newPageText')}</span>
                <Button size="sm" variant="secondary" className="shrink-0" onClick={page.make}>{t('unsaved.tryAgain')}</Button>
                <IconButton aria-label={t('unsaved.discardConfirm')} title={t('unsaved.discardConfirm')} onClick={() => void discard()}>
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              </div>
            )}
          </div>
        )}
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
        text={(
          <BlockEditor
            doc={doc}
            readOnly={readOnly}
            ariaLabel={title || 'Page content'}
            fullWidth={database}
            compact={database}
            spellcheck={preferences.general.spellcheck}
            focusRef={editorRef}
            parentPageId={id}
            onLeaveToTitle={toTitle}
          />
        )}
      />
    </div>
  );
};
