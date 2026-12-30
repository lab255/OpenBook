import {useEffect, useLayoutEffect, useRef, useState, type RefObject} from 'react';
import {XMarkIcon} from '@heroicons/react/24/outline';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';
import {useNetworkViewOnly} from '@/lib/networkView';
import {useAccount, useHud, usePlatformCapabilities, useTheme, useTranslation} from '@/providers';

/** Persisted so a dismissal sticks across reloads (and never nags again). */
const DISMISS_KEY = 'openbook.onboarding.publishNudge';

/** The page list keeps its heading and three rows. */
const LIST_PX = 120;
const LINE_PX = 36;
const MARGINS_PX = 12;

/**
 * A tasteful, dismissible "sign up free to publish" prompt for the genuinely
 * unauthenticated user — the on-ramp from local-first into a first publish
 * (OB-206). It sits at the foot of the sidebar and only ever appears when no
 * account is connected; signing in (or dismissing it) retires it for good. We
 * never force it: local-first stays the default, this is just the door.
 *
 * The CTA opens Settings → Account, where the actual sign-in / add-account flow
 * lives, rather than firing the OAuth popup straight from the sidebar.
 *
 * In a low window the pages come first: the card is one line, or goes, where it
 * would leave the page list (`list`, which has the remaining height) too little.
 */
export default function OnboardingNudge({list}: {list?: RefObject<HTMLElement | null>}) {
  const {t} = useTranslation();
  const {connected, accounts} = useAccount();
  const {servedSameOrigin} = usePlatformCapabilities();
  const viewOnly = useNetworkViewOnly();
  const {setHud} = useHud();
  const {appearance} = useTheme();
  // Hidden until we've read storage on the client, so the server-rendered HTML
  // (which can't see localStorage) and the first client render agree — no
  // hydration mismatch (see I18nProvider for the same SSR tradeoff).
  const [dismissed, setDismissed] = useState(true);

  useEffect(() => {
    try {
      setDismissed(localStorage.getItem(DISMISS_KEY) === '1');
    } catch {
      setDismissed(false);
    }
  }, []);

  // Only nudge a truly unauthenticated user: no live account, none stored.
  // Never on the sidecar-served LAN UI (STAB-9): its CTA opens a sign-in that
  // can't complete over a plain-LAN origin (insecure context → identity JWS
  // won't bind), so the whole upsell is a dead end for a network guest.
  const shown = !(dismissed || connected || accounts.length > 0 || servedSameOrigin || viewOnly);

  const box = useRef<HTMLDivElement>(null);
  const cardPx = useRef(0);
  const [fits, setFits] = useState<'card' | 'line' | 'none'>('card');
  const size = list ? fits : 'card';
  useLayoutEffect(() => {
    const pages = list?.current;
    if (!shown || !pages || typeof ResizeObserver === 'undefined') return;
    const fit = (): void => {
      const now = box.current ? box.current.offsetHeight + MARGINS_PX : 0;
      if (size === 'card') cardPx.current = now;
      // The two share this height, whatever stands here now.
      const room = pages.offsetHeight + now - LIST_PX;
      setFits(room >= cardPx.current ? 'card' : room >= LINE_PX + MARGINS_PX ? 'line' : 'none');
    };
    fit();
    const resized = new ResizeObserver(fit);
    resized.observe(pages);
    return () => resized.disconnect();
  }, [list, shown, size]);

  if (!shown || size === 'none') return null;

  const dismiss = (): void => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* ignore (private mode / quota) */
    }
  };

  const openSignIn = (): void =>
    setHud((draft) => {
      draft.settings.open = true;
      draft.settings.tab = 'signin';
      return draft;
    });

  const close = (place: string) => (
    <button
      type="button"
      aria-label={t('account.nudge.dismiss')}
      title={t('account.nudge.dismiss')}
      onClick={dismiss}
      className={cn('ob-compact flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground', place)}
    >
      <XMarkIcon className="h-3.5 w-3.5" />
    </button>
  );

  if (size === 'line') {
    return (
      <div
        ref={box}
        data-onboarding-nudge="line"
        className="mx-2 mb-1.5 mt-1.5 flex shrink-0 items-center rounded-lg border border-border bg-sheet-1 pr-1 text-sheet-1-foreground"
        style={{height: LINE_PX}}
      >
        <button
          type="button"
          title={t('account.nudge.body')}
          onClick={openSignIn}
          className="h-full min-w-0 flex-1 truncate rounded-lg pl-3 text-left text-sm font-medium"
        >
          {t('account.nudge.line')}
        </button>
        {close('')}
      </div>
    );
  }

  return (
    <div
      ref={box}
      data-onboarding-nudge="card"
      className="relative mx-2 mb-1.5 mt-1.5 rounded-lg border border-border bg-sheet-1 p-3 text-sheet-1-foreground"
    >
      {close('absolute right-1.5 top-1.5')}
      <p className="pr-6 text-sm font-semibold">{t('account.nudge.title')}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{t('account.nudge.body')}</p>
      {/* CTA fill is mode-aware: on the tinted default the primary (blue) pops on
          the pale sheet; on the full-accent sidebar a primary-blue fill barely
          separates from the blue surface (OB-377), so a light neutral `secondary`
          chip reads instead (it keeps its own surface + ink under the sheet). */}
      <Button
        variant={appearance.sidebar === 'accent' ? 'secondary' : 'default'}
        size="sm"
        className="mt-2.5 w-full"
        onClick={openSignIn}
      >
        {t('account.nudge.cta')}
      </Button>
    </div>
  );
}
