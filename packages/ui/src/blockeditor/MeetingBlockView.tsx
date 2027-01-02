import {MeetingPageContext} from './meetingPageContext';
import {useContext, useEffect, useMemo, useState, useSyncExternalStore} from 'react';
import {t} from '@/i18n';
import {assetBridge, subscribeAssetBridge} from '@/lib/assetBridge';
import {getPageIdForDoc} from '@/lib/aiBridge';
import {visibleBlocks, blockChildren, blockProp, blockType, insertBlock} from './model';
import type {CustomBlockDef, CustomBlockProps} from './registry';
import {exportMeetingAudio} from './meetingAudioExport';
import {hasMeetingSummary} from './meetingSummaryBlocks';
import {useMeetingSummary} from './MeetingSummary';
import {MeetingManagementMenu} from './MeetingManagementMenu';
import {MeetingHeader} from './MeetingHeader';
import {MeetingTranscript} from './MeetingTranscript';
import {meetingManagementVisible} from './meetingManagement';
import {MeetingTabs, type MeetingTab} from './MeetingTabs';
import {useKitLock} from './kit/lock';
import {KitFrame, NameDescriptionFields} from './kit/KitFrame';
import {meetingRecorder, type MeetingAudio, type MeetingSegment} from './meetingSessions';

export function MeetingBlockView({block, editor, pageReadOnly, children, summaryChildren}: CustomBlockProps) {
  const [selectedTab, showTab] = useState<MeetingTab | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);
  const locked = useKitLock();
  const readOnly = editor.readOnly || pageReadOnly || locked;
  const session = meetingRecorder(editor, block, useContext(MeetingPageContext) ?? getPageIdForDoc(editor.doc) ?? '');
  const chromeEditor = useMemo(() => ({...editor, readOnly}), [editor, readOnly]);
  useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  const [, tick] = useState(0);
  const active = session.active;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
  useEffect(() => {
    session.attach(editor, block);
    return () => session.detach(editor);
  }, [session, editor.doc, block]);
  useEffect(() => { session.setReadOnly(readOnly); }, [readOnly, session]);
  const saved = blockProp<MeetingAudio[]>(block, 'audioChunks') ?? [];
  const completed = blockProp<string[]>(block, 'transcriptionCompleted') ?? [];
  const transcript = blockProp<MeetingSegment[]>(block, 'transcript') ?? [];
  const elapsed = session.elapsedMs;
  const status = session.active ? session.mode : blockProp<string>(block, 'status') ?? 'idle';
  const canTranscribe = useSyncExternalStore(subscribeAssetBridge, assetBridge.canTranscribe, assetBridge.canTranscribe);
  const summary = useMeetingSummary({block, editor, readOnly, status, transcript, children: summaryChildren});
  const control = <section className="obe-meeting" aria-label={t('meetingBlock.label')}>
    <MeetingHeader session={session} status={status} elapsed={elapsed} readOnly={readOnly} pageReadOnly={pageReadOnly} locked={locked}
      management={meetingManagementVisible(readOnly, saved, transcript) && <MeetingManagementMenu showTab={showTab} block={block} editor={editor} session={session} readOnly={readOnly}
        saved={saved} transcript={transcript} canTranscribe={canTranscribe} summary={summary} exporting={exporting}
        onExport={async () => {
          setExporting(true); setExportError(false);
          try { await exportMeetingAudio(saved, blockProp<string>(block, 'title') || t('meetingBlock.label')); }
          catch { setExportError(true); }
          finally { setExporting(false); }
        }} />} />
    {exportError && <p role="alert">{t('meetingBlock.exportAudioFailed')}</p>}
    {session.error && <p role="alert">{session.error}</p>}
    {!canTranscribe && <p>{t(!__OB_SAFE_EXPORT_VIEWER__ && assetBridge.target()?.notAllowed ? 'meetingBlock.notAllowed' : 'meetingBlock.noAI')}</p>}
    <MeetingTabs selected={selectedTab} onSelect={showTab} status={status} attention={session.unsaved || session.chunks.some((c) => !!c.error)} hasSummary={hasMeetingSummary(block)}
      transcript={<MeetingTranscript saved={saved} completed={completed} transcript={transcript} session={session} readOnly={readOnly} canTranscribe={canTranscribe} />}
      summary={summary.content}
      notes={<section className="obe-meeting-notes" aria-label={t('meetingBlock.notes')}>{children}
        {!readOnly && (__OB_SAFE_EXPORT_VIEWER__ ? !blockChildren(block)?.toArray().some((child) => String(blockType(child)) !== 'meetingsummary') : !(blockChildren(block) ? visibleBlocks(blockChildren(block)!) : []).some((child) => String(blockType(child)) !== 'meetingsummary')) && <button type="button" onClick={() => editor.doc.transact(() => {
          const notes = blockChildren(block);
          if (notes) insertBlock(editor.doc, notes, notes.length, {type: 'paragraph'});
        }, 'local')}>{t('meetingBlock.addNote')}</button>}</section>} />
  </section>;
  return <KitFrame block={block} editor={chromeEditor} kind="meeting" defaultName={t('meetingBlock.label')}
    labelKey="title" symbol={false} control={control}
    config={<NameDescriptionFields block={block} editor={chromeEditor} nameKey="title" namePlaceholder={t('meetingBlock.label')} />} />;
}

export const MEETING_BLOCK: CustomBlockDef = {
  type: 'meeting', render: MeetingBlockView,
  slash: {label: 'Meeting', hint: 'Record audio, transcribe and take notes', keywords: 'meeting record recorder audio microphone transcript notes', group: 'interactive',
    make: () => ({type: 'meeting', children: [{type: 'paragraph'}]})},
};

export const MEETING_SUMMARY_BLOCK: CustomBlockDef = {
  type: 'meetingsummary', render: ({children}) => <section>{children}</section>,
};
