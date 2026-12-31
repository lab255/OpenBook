import {useEffect} from 'react';
import {ICON_PROPERTY_ID} from '@book.dev/sdk';
import {useData} from '@/data';
import {isOwnLibrary} from '@/lib/networkAudience';
import {hydratePageAppearance, setAppearanceBackend, shownAppearance} from '@/lib/pageAppearance';
import {isIconStored, setIconPersister, writePageIcon} from '@/lib/pageIcon';
import {useLastPerson} from '@/lib/person';
import {openForProperties, saveProperty, unsavedProperties} from '@/lib/unsavedProperties';
import {usePlatformCapabilities} from '@/providers/PlatformCapabilitiesProvider';
import {t} from '@/i18n';
import {dismissToast, showToast} from '@/components/ui/toast';

/**
 * Wires the per-page appearance store (lib/pageAppearance) and the icon store
 * (lib/pageIcon) to the data client: writes persist a page's theme / cover /
 * typefaces / full-width / icon onto `page.properties`, and a lazy load hydrates
 * the appearance cache the first time a page's appearance is read. Renders
 * nothing. Mounted once at the app root (alongside AiBridgeHost).
 */
export function PageAppearanceHost() {
  const client = useData();
  const person = useLastPerson();
  const own = isOwnLibrary(client, !!usePlatformCapabilities().serverControls);
  useEffect(() => {
    /** What is said about icons that weren't saved, to the person who chose them. */
    const said = new Map<string, number>();
    const unsay = (pageId: string): void => { if (said.has(pageId)) dismissToast(said.get(pageId)!); said.delete(pageId); };
    let gone = false;
    setAppearanceBackend({
      persist: (pageId, key, value) => saveProperty(client, {pageId, own, key, value, was: shownAppearance(pageId, key)}),
      migrate: (pageId, propertyKey, value) => {
        void client.setPageProperties(pageId, {[propertyKey]: value}).catch(() => undefined);
      },
      load: (pageId) => {
        void client
          .getPage(pageId)
          .then((p) => hydratePageAppearance(pageId, {...p?.properties, ...unsavedProperties(pageId)}))
          .catch(() => undefined);
      },
    });
    setIconPersister((pageId, emoji) => {
      unsay(pageId);
      return client.setPageProperties(pageId, {[ICON_PROPERTY_ID]: emoji}).then(() => unsay(pageId), (error: unknown) => {
        unsay(pageId);
        if (!gone && !isIconStored(pageId, emoji ?? '')) said.set(pageId, showToast({
          message: t('unsaved.icon'), actionLabel: t('unsaved.tryAgain'), durationMs: Infinity,
          onAction: () => { if (!isIconStored(pageId, emoji ?? '')) writePageIcon(pageId, emoji ?? ''); },
        }));
        throw error;
      });
    });
    const close = openForProperties(client, own);
    return () => {
      close();
      gone = true;
      [...said.keys()].forEach(unsay);
      setAppearanceBackend(null);
      setIconPersister(null);
    };
  }, [client, person, own]);
  return null;
}

export default PageAppearanceHost;
