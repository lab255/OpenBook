import {FileText} from 'lucide-react';
import {InfoTip} from '@/components/ui/info-tip';
import {STATUS_INK_CLASS} from '@/lib/statusStyles';
import {cn} from '@/lib/utils';
import {useTranslation} from '@/providers';

export type FormReach = 'browserLocal' | 'checking' | 'pageLimited' | 'unpublished' | 'addressLimited' | 'guestBlocked' | 'liveAt' | 'live';

const LINK = 'underline underline-offset-2 hover:text-foreground';

/** Says that the page has a form for others, and whether people who aren't signed in get to it. */
export function FormLine({ready, reach, host, onOpenSettings, onOpenAccess}: {
  ready: boolean;
  reach: FormReach;
  host: string | null;
  onOpenSettings?: () => void;
  onOpenAccess?: () => void;
}) {
  const {t} = useTranslation();
  const blocked = reach === 'guestBlocked';
  return (
    <div data-form-public-submissions data-form-not-ready={!ready || undefined} aria-live="polite" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <FileText aria-hidden className="h-4 w-4 shrink-0" />
      {ready ? (
        <>
          <span>{t('share.forms.accepts')}</span>
          <InfoTip text={reach === 'liveAt' ? t('share.forms.reachability.liveAt', {host: host ?? ''}) : t(`share.forms.reachability.${reach}`)} />
          {blocked && <span className={STATUS_INK_CLASS.warn}>{t('share.forms.blocked')}</span>}
          {blocked && onOpenAccess && <button type="button" className={LINK} onClick={onOpenAccess}>{t('sharePage.changeThere')}</button>}
        </>
      ) : <span className={cn('min-w-0', STATUS_INK_CLASS.warn)}>{t('share.forms.notReady')}</span>}
      {onOpenSettings && <button type="button" className={cn(LINK, 'ml-auto text-muted-foreground')} onClick={onOpenSettings}>{t('share.forms.settings')}</button>}
    </div>
  );
}
