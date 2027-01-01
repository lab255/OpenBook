import {Lock, Plug, type LucideIcon} from 'lucide-react';
import {useLibraryClosed} from '@/lib/libraryClosed';
import {isMacPlatform} from '@/lib/shortcuts';
import {usePlatformCapabilities, useTranslation} from '@/providers';
import {libraryHostLabel, useLibrary} from '@/providers/LibraryProvider';

/**
 * Says that the open library refuses the sign-in in use because it takes only those for
 * another address. That can only be changed on the computer that holds the library, so
 * nothing is offered here. Somebody who opened the port of this computer that is there for
 * apps is told where the library is instead. It stands in place of the page, or in a line
 * above one that was open already.
 */
export function LibraryClosed() {
  const {refusal} = useLibraryClosed();
  const inMacApp = !!usePlatformCapabilities().serverControls && isMacPlatform;
  const {t} = useTranslation();
  if (refusal === 'agents') {
    return <Notice icon={Plug} title={t('otherAddress.appsTitle')} text={t(inMacApp ? 'otherAddress.apps.mac' : 'otherAddress.apps.computer')} />;
  }
  if (!refusal) return null;
  return <Notice icon={Lock} title={t('otherAddress.title')} text={t('otherAddress.stays')} />;
}

function Notice({icon: Icon, title, text}: {icon: LucideIcon; title: string; text: string}) {
  const {covers} = useLibraryClosed();
  const {library} = useLibrary();
  if (!covers) {
    return (
      <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-border px-6 py-1.5 text-center text-xs text-muted-foreground print:hidden">
        <p><strong className="font-medium text-foreground">{title}</strong><br />{text}</p>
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
      </div>
    </section>
  );
}
