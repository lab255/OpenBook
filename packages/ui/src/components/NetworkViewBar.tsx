import {useEffect} from 'react';
import {isNetworkViewOnly, onNetworkViewRefusal} from '@book.dev/sdk';
import {showToast} from '@/components/ui/toast';
import {useData} from '@/data';
import {useNetworkViewOnly} from '@/lib/networkView';
import {useCanWrite} from '@/lib/useCanWrite';
import {useTranslation} from '@/providers';

/** Several changes can be refused at once; one message is enough. */
const TOLD_FOR_MS = 7000;

/**
 * Says, for as long as it is so, that the library can only be viewed over the network and
 * where to go instead: in a browser and in the app alike. A change that is refused anyway
 * is reported, so that it never looks saved.
 */
export default function NetworkViewBar() {
  const {t} = useTranslation();
  const client = useData();
  useCanWrite(); // asks the server what is possible here, also when no page is open
  const viewOnly = useNetworkViewOnly();
  useEffect(() => {
    let told = 0;
    return onNetworkViewRefusal((refused) => {
      if (refused !== client || !isNetworkViewOnly(client) || Date.now() - told < TOLD_FOR_MS) return;
      told = Date.now();
      showToast({message: t('networkView.notSaved')});
    });
  }, [client, t]);
  // What a database cell holds and the library doesn't have must not look saved.
  useEffect(() => {
    if (!viewOnly) return;
    document.querySelectorAll<HTMLInputElement>('input[data-cell]').forEach((cell) => {
      if (cell.value === cell.defaultValue) return;
      cell.setAttribute('aria-invalid', 'true');
      cell.style.color = 'hsl(var(--destructive))';
      cell.title = t('networkView.notSaved');
    });
  }, [viewOnly, t]);
  if (!viewOnly) return null;
  return (
    <p role="status" data-network-view className="shrink-0 border-b border-border px-6 py-1.5 text-center text-xs text-muted-foreground print:hidden">
      {t('networkView.bar')}
    </p>
  );
}
