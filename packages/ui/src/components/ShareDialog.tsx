import {useEffect, useState, useSyncExternalStore} from 'react';
import {Share2} from 'lucide-react';
import {SHARE_DIALOG, SharePanel} from '@/components/share/SharePanel';
import {Dialog, DialogContent, DialogTrigger, DIALOG_EXIT_MS} from '@/components/ui/dialog';
import {focusPanel} from '@/components/ui/dialog-focus';
import {IconButton} from '@/components/ui/icon-button';
import {TooltipProvider} from '@/components/ui/tooltip';
import {useLibraryRights} from '@/lib/rights';
import {clearShareTarget, readShareTarget, shareDialogVersion, subscribeShareDialog} from '@/lib/shareDialog';
import {canWriteFromInstance, useInstanceAnswer} from '@/lib/useCanWrite';
import {useTranslation} from '@/providers';

/**
 * Whether this library's server can share pages (`null` until it has said who is asking, `false`
 * for one without accounts of any kind), and whether whoever is here manages sharing. The other
 * people of the library see who can open a page. Whether Share is offered: see {@link useRights}.
 */
export function useSharingCapability(): {supported: boolean | null; canManage: boolean} {
  const {info, said} = useInstanceAnswer();
  const canManage = info !== null && canWriteFromInstance(info);
  // Until it is known who asks, only a yes counts.
  return {supported: canManage ? true : said ? info !== null : null, canManage};
}

/**
 * Who can open one page: anyone with the link, the members, the people added to it, and
 * whether the pages under it are included. Somebody who can't change that (`canManage: false`)
 * sees it only. In the app, {@link ShareDialogHost} opens it.
 */
export default function ShareDialog({pageId, canManage = true, open: openProp, onOpenChange, showTrigger = true}: {
  pageId: string;
  canManage?: boolean;
  /** Whether it is open, where the caller decides that. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Whether it has a button of its own. */
  showTrigger?: boolean;
}) {
  const {t} = useTranslation();
  const [openState, setOpenState] = useState(false);
  const setOpen = onOpenChange ?? setOpenState;
  return (
    <Dialog open={openProp ?? openState} onOpenChange={setOpen}>
      {showTrigger && (
        <DialogTrigger asChild>
          <IconButton size="sm" aria-label={t('share.open')} title={t('share.open')}>
            <Share2 className="h-4 w-4" />
          </IconButton>
        </DialogTrigger>
      )}
      <TooltipProvider disableHoverableContent>
        {/* The focus starts on the dialog: its first control changes who can open the page. */}
        <DialogContent size="sm" className={SHARE_DIALOG} onOpenAutoFocus={focusPanel}>
          <SharePanel pageId={pageId} canManage={canManage} onClose={() => setOpen(false)} />
        </DialogContent>
      </TooltipProvider>
    </Dialog>
  );
}

/**
 * The single mounted host that opens the Share dialog imperatively — driven by
 * the {@link requestShareDialog} store so the toolbar, publish indicator,
 * command palette, and page "…" menu share one open state. Renders nothing
 * until a page is targeted, and only when the server actually supports sharing.
 * Mounted once in the app shell (see DefaultLayout).
 */
export function ShareDialogHost() {
  useSyncExternalStore(subscribeShareDialog, shareDialogVersion, shareDialogVersion);
  const target = readShareTarget();
  const [retainedTarget, setRetainedTarget] = useState(target);
  const {supported, canManage} = useSharingCapability();
  const {settled, member} = useLibraryRights();
  useEffect(() => {
    if (target !== null) {
      setRetainedTarget(target);
      return;
    }
    if (retainedTarget === null) return;
    // Keep Radix mounted through dialog.tsx's 120ms teardown delay (DIALOG_EXIT_MS); its
    // presence/focus scope can then restore focus before the retained page clears.
    const timeout = window.setTimeout(() => setRetainedTarget(null), DIALOG_EXIT_MS);
    return () => window.clearTimeout(timeout);
  }, [retainedTarget, target]);
  const renderedTarget = target ?? retainedTarget;
  // It isn't offered to them, so this is only about a request from before that was known.
  if (!renderedTarget || supported === false || (settled && !member)) return null;
  return (
    <ShareDialog
      key={renderedTarget}
      pageId={renderedTarget}
      canManage={canManage}
      showTrigger={false}
      open={target !== null}
      onOpenChange={(next) => {
        if (!next) clearShareTarget();
      }}
    />
  );
}
