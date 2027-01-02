import {useCallback} from 'react';
import {sendSchemaSaves} from '@/components/database/saveDatabaseSchema';
import {useConfirm, useTranslation} from '@/providers';
import {conflictedPageIds} from './pageDocActions';
import {flushPageSaves, isPageStuck, openPageIds, pageHasUnsavedEdits, sendUnsavedEdits} from './pageSaveStatus';
import {leaveField, saveBeforeLeaving} from './saveBeforeLeaving';
import {saveForWindow} from './saveForWindow';

/**
 * In a browser nobody waits for us: a tab that closes or reloads gives one last moment to
 * send something, and never tells whether it arrived. So send only what is unsaved, in
 * requests that outlive the page (see `sendTracked` in the SDK). A phone can drop a tab in
 * the background without a word, so save as soon as the tab is out of sight, too.
 * It asks first only if that can't be trusted: a save failed or gets no answer, or there is no
 * connection. Asked each time, people would learn to click it away.
 * A window of the app does wait, and asks the page itself.
 */
export function saveWhenPageCloses(): () => void {
  saveForWindow();
  let leaving = false;
  const leave = () => { leaving = true; leaveField(); sendUnsavedEdits(); sendSchemaSaves(); };
  const back = () => { leaving = false; };
  const unsaved = () => openPageIds().filter(pageHasUnsavedEdits);
  const save = () => { for (const id of unsaved()) void flushPageSaves(id).catch(() => undefined); };
  const hide = () => { if (!leaving && document.visibilityState === 'hidden') save(); };
  const ask = (event: BeforeUnloadEvent) => {
    // Without a connection, a field that is still being typed in is as unsaved as the rest.
    if (!navigator.onLine) leaveField()();
    if (!unsaved().some((id) => !navigator.onLine || isPageStuck(id))) return;
    save(); // while they read the question
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', ask);
  window.addEventListener('pagehide', leave);
  window.addEventListener('pageshow', back);
  document.addEventListener('visibilitychange', hide);
  return () => {
    window.removeEventListener('beforeunload', ask);
    window.removeEventListener('pagehide', leave);
    window.removeEventListener('pageshow', back);
    document.removeEventListener('visibilitychange', hide);
  };
}

/** Reloads for a setting that needs it, after saving. `change` runs just before, and only if
 *  the person doesn't stay. */
export function useReloadAfterSaving(): (change: () => void) => Promise<void> {
  const confirm = useConfirm();
  const {t} = useTranslation();
  return useCallback(async (change) => {
    const answer = await saveBeforeLeaving();
    if (answer === 'stay') return;
    if (answer === 'failed' && !await confirm({
      title: t('leave.title'), description: t('leave.body'),
      cancelText: t('leave.keep'), confirmText: t('leave.reload'), destructive: true,
    })) return;
    change();
    // They have decided. The browser must not ask the same thing again.
    if (answer === 'failed' || conflictedPageIds().length) {
      window.addEventListener('beforeunload', (event) => event.stopImmediatePropagation(), {capture: true, once: true});
    }
    window.location.reload();
  }, [confirm, t]);
}
