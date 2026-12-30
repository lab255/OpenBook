import {useEffect, useState, useSyncExternalStore} from 'react';
import {useData} from '@/data';
import {useHud, useNavigation} from '@/providers';
import {STATUS_DOT_CLASS} from '@/lib/statusStyles';
import {cn} from '@/lib/utils';
import {usePageAccess} from '@/lib/useCanWrite';
import {useNetworkViewOnly} from '@/lib/networkView';
import {t} from '@/i18n';
import {activeSessions, meetingSessions, getVersion, meetingTime, setMeetingSessionClient, subscribe, waitsForAuthor, type MeetingRecorder} from '@/blockeditor/meetingSessions';
import {heldDoc} from '@/lib/openDocs';
import {isOwnLibrary} from '@/lib/networkAudience';
import {usePlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';
import {useConfirm} from '@/providers/ConfirmProvider';
import {Button} from './ui/button';

/** App lifetime persistence bridge; navigation only detaches the block view. */
export function MeetingSessionHost() {
  const client = useData();
  const own = isOwnLibrary(client, !!usePlatformCapabilities().serverControls);
  const viewOnly = useNetworkViewOnly();
  useSyncExternalStore(subscribe, getVersion, getVersion);
  const pages = [...new Set(activeSessions().map((session) => session.pageId))];
  const {hud} = useHud();
  useEffect(() => {
    setMeetingSessionClient(client, own);
    return () => {
      activeSessions().forEach((session) => session.stop());
      setMeetingSessionClient(null);
    };
  }, [client, own]);
  return <>
    {pages.map((pageId) => <StopsWithoutAccess key={pageId} pageId={pageId} />)}
    {!hud.present.open && <RecordingBubble canWrite={!viewOnly} />}
  </>;
}

/** What is recorded for a page goes into it, also after leaving it: it ends when that can't be. */
function StopsWithoutAccess({pageId}: {pageId: string}) {
  const {access} = usePageAccess(pageId);
  useEffect(() => {
    if (access === 'no') activeSessions().forEach((session) => { if (session.pageId === pageId) session.setReadOnly(true); });
  }, [access, pageId]);
  return null;
}

export function RecordingBubble({canWrite, presenting = false}: {canWrite: boolean; presenting?: boolean}) {
  const confirm = useConfirm();
  const {selectPageAtBlock} = useNavigation();
  useSyncExternalStore(subscribe, getVersion, getVersion);
  // One that waits for its author is part of their held page, if that is open. Otherwise it shows here.
  const waits = (session: MeetingRecorder) => !__OB_SAFE_EXPORT_VIEWER__ && waitsForAuthor(session);
  const sessions = meetingSessions().filter((session) => waits(session) ? !heldDoc(session.pageId) : (presenting || !session.visible) && ((session.unsaved || session.error) || (canWrite && !session.readOnly && ['recording', 'paused'].includes(session.mode))));
  const [, tick] = useState(0);
  const running = canWrite && sessions.some((session) => session.mode === 'recording');
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return <aside aria-label={t('meetingBlock.recordingSessions')} className="fixed bottom-4 right-4 z-menu pointer-events-auto flex max-w-[calc(100vw-2rem)] flex-col gap-2 print:hidden">
    <span className="sr-only" role="status" aria-live="polite">{sessions.map((session) => waits(session) ? t('unsaved.recording') : session.error || t(`meetingBlock.${session.unsaved && !session.active ? 'needsAttention' : session.mode === 'paused' ? 'paused' : 'recording'}`)).join(', ')}</span>
    {sessions.map((session) => <div key={__OB_SAFE_EXPORT_VIEWER__ ? `${session.pageId}:${session.blockId}` : sessions.indexOf(session)} className="flex flex-wrap items-center gap-2 rounded-full border border-border bg-popover pl-3 pr-1 py-1.5 text-xs text-popover-foreground shadow-overlay">
      <span aria-hidden="true" className={cn('size-2 rounded-full', waits(session) ? STATUS_DOT_CLASS.warn : session.unsaved || session.error ? STATUS_DOT_CLASS.bad : session.mode === 'paused' ? STATUS_DOT_CLASS.warn : STATUS_DOT_CLASS.ok)} />
      <span>{waits(session) ? t('unsaved.recording') : (session.unsaved || session.error) ? t(session.chunks.some((chunk) => chunk.phase === 'uploadFailed') ? 'meetingBlock.uploadFailedStatus' : 'meetingBlock.needsAttention') : t(`meetingBlock.${session.mode === 'paused' ? 'paused' : 'recording'}`)}</span>
      {session.active && <span className="tabular-nums" aria-label={t('meetingBlock.elapsed')}>{meetingTime(session.elapsedMs)}</span>}
      {canWrite && session.active && <Button size="xs" variant="ghost" onClick={() => session.mode === 'paused' ? session.resume() : session.pause()}>{t(`meetingBlock.${session.mode === 'paused' ? 'resume' : 'pause'}`)}</Button>}
      {session.active && <Button size="xs" variant="ghost" onClick={() => session.stop()}>{t('meetingBlock.stop')}</Button>}
      {!waits(session) && <Button size="xs" variant="ghost" onClick={() => selectPageAtBlock(session.pageId, session.blockId)}>{t('meetingBlock.goToMeeting')}</Button>}
      {(waits(session) || session.unsaved || session.error) && <Button size="xs" variant="ghost" onClick={async () => {
        if (await confirm({title: t('meetingBlock.discardConfirm'), description: t('meetingBlock.discardConfirmBody'), confirmText: t('meetingBlock.discard'), destructive: true})) session.discard();
      }}>{t('meetingBlock.discard')}</Button>}
    </div>)}
  </aside>;
}
