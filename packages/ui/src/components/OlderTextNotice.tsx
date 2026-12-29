import {useEffect, useState} from 'react';
import type * as Y from 'yjs';
import type {PageSnapshot} from '@book.dev/sdk';
import {declineOlderText, findOlderText, isOlderTextSettled, onOlderTextSettled, readOlderText} from '@/blockeditor/olderText';
import {Button} from '@/components/ui/button';
import {showToast} from '@/components/ui/toast';
import {useData} from '@/data';
import {useTranslation} from '@/providers';

/**
 * Tells someone who can edit the page that it has text which isn't shown, and offers to
 * put it above the rest. It stays until somebody decides, because nothing else keeps the
 * text in reach, and it changes nothing by itself.
 */
export function OlderTextNotice({pageId, doc, stored, onShown}: {
  pageId: string;
  doc: Y.Doc;
  /** The page as it was last read or saved. */
  stored: () => PageSnapshot | null;
  onShown: () => void;
}) {
  const client = useData();
  const {t} = useTranslation();
  const [older, setOlder] = useState<PageSnapshot | null>(null);
  const [settled, setSettled] = useState(() => isOlderTextSettled(doc));
  const [busy, setBusy] = useState(false);

  useEffect(() => onOlderTextSettled(doc, () => setSettled(isOlderTextSettled(doc))), [doc]);
  useEffect(() => {
    const data = stored();
    if (!data) return;
    let current = true;
    // The text can wait: when history can't be read now, the next visit finds it.
    findOlderText(client, pageId, data, doc).then((found) => { if (current) setOlder(found); }, () => {});
    return () => { current = false; };
  }, [client, pageId, doc]);

  if (!older || settled) return null;

  const show = async (): Promise<void> => {
    setBusy(true);
    try {
      const hide = (await readOlderText(client, pageId, older))(doc);
      onShown();
      showToast({message: t('page.olderTextShown'), actionLabel: t('common.undo'), onAction: hide});
    } finally {
      setBusy(false);
    }
  };
  const decline = (): void => {
    showToast({message: t('page.olderTextNotNeeded'), actionLabel: t('common.undo'), onAction: declineOlderText(doc)});
  };

  return (
    <div data-older-text className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border border-border py-2 pl-3 pr-2 text-sm">
      <span className="w-60 min-w-0 grow">{t('page.olderText')}</span>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={decline}>{t('page.olderTextDecline')}</Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void show()}>{t('page.showOlderText')}</Button>
      </div>
    </div>
  );
}
