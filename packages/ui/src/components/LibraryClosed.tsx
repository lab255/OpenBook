import {useState, type ReactNode} from 'react';
import {Lock, Plug, type LucideIcon} from 'lucide-react';
import {isForbidden} from '@/components/settings/adminGate';
import {Button} from '@/components/ui/button';
import {showToast} from '@/components/ui/toast';
import {useData} from '@/data';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {isMacPlatform} from '@/lib/shortcuts';
import {useNavigation, useOptionalAccount, usePlatformCapabilities, useTranslation} from '@/providers';
import {libraryHostLabel, useLibrary} from '@/providers/LibraryProvider';

/**
 * Says that the open library refuses the sign-in in use because it takes only those for
 * another address, and lets its owner change that. Somebody who opened the port of this
 * computer that is there for apps is told where the library is instead. It stands in place
 * of the page, or in a line above one that was open already.
 */
export function LibraryClosed() {
  const {refusal} = useLibraryClosed();
  const account = useOptionalAccount();
  const inMacApp = !!usePlatformCapabilities().serverControls && isMacPlatform;
  const {t} = useTranslation();
  if (refusal === 'agents') {
    return <Notice icon={Plug} title={t('otherAddress.appsTitle')} text={t(inMacApp ? 'otherAddress.apps.mac' : 'otherAddress.apps.computer')} />;
  }
  if (!refusal || !account) return null;
  const {claims: {aud}, who} = refusal;
  return <Refused key={who} named={typeof aud === 'string' && aud !== ''} remint={account.remintIdentity} />;
}

/** `named`: the sign-in is for this server's own name. The library then has to be given that
 *  name, which it lets nobody do from here, so that nothing is changed in vain. */
function Refused({named, remint}: {named: boolean; remint: () => Promise<unknown>}) {
  const {t} = useTranslation();
  const client = useData();
  const {covers, answer, setAnswer} = useLibraryClosed();
  const {retryInitialLoad} = useNavigation();
  const state = named ? 'stays' : answer ?? 'offer';
  const [busy, setBusy] = useState(false);

  const accept = async () => {
    setBusy(true);
    let changed = false;
    try {
      await client.setInstancePolicy({requireAudience: false});
      changed = true;
      if (covers) retryInitialLoad(); // first, so that no start page shows before the pages do
      await client.getInstanceInfo(); // now it opens, and this goes
      showToast({message: t('otherAddress.accepted')});
      void remint(); // everything that is open is read again with the new one
    } catch (failure) {
      setAnswer(!isForbidden(failure) ? 'failed' : changed ? 'stays' : 'refused');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Notice icon={Lock} title={t('otherAddress.title')} text={t(`otherAddress.${state}`)}>
      {(state === 'offer' || state === 'failed') && (
        <Button variant="outline" size={covers ? 'default' : 'sm'} disabled={busy} onClick={() => void accept()}>{t('otherAddress.accept')}</Button>
      )}
    </Notice>
  );
}

function Notice({icon: Icon, title, text, children}: {icon: LucideIcon; title: string; text: string; children?: ReactNode}) {
  const {covers} = useLibraryClosed();
  const {library} = useLibrary();
  if (!covers) {
    return (
      <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border px-6 py-1.5 text-center text-xs text-muted-foreground print:hidden">
        <p><strong className="font-medium text-foreground">{title}</strong><br />{text}</p>
        {children}
      </div>
    );
  }
  return (
    <section role="status" className="flex h-full min-h-0 w-full items-center justify-center overflow-y-auto px-6 py-20">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Icon className="h-6 w-6" aria-hidden />
        </div>
        <div className="space-y-1.5">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">{text}</p>
          {library.serverUrl && <p className="text-xs text-muted-foreground">{libraryHostLabel(library.serverUrl)}</p>}
        </div>
        {children}
      </div>
    </section>
  );
}
