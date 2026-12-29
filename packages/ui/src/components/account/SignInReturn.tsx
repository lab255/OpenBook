import React, {useEffect, useRef, useState} from 'react';
import {Loader2} from 'lucide-react';
import {OpenBookLogo} from '@/components/brand';
import {Button} from '@/components/ui/button';
import type {TKey} from '@/i18n';
import {forgetReturnPlace, isSeparateWindow, isSignInResult, returnUrl, type SignInEndedMessage} from '@/lib/signInReturn';
import {ACCOUNT_CHANNEL, handoffAccountToken} from '@/providers/AccountProvider';
import {I18nProvider, useTranslation} from '@/providers/I18nProvider';

/** Longer than a slow token check; an answer that comes later still counts. */
const ANSWER_TIMEOUT_MS = 15_000;

type Problem = 'cancelled' | 'expired' | 'unavailable' | 'failed' | 'noAnswer' | 'unknown';
type Outcome = {kind: 'working'} | {kind: 'done'; name: string | null} | {kind: Problem};

/** The address can name a problem, but the page only ever shows its own words. Without
 *  a token or a problem, as after a reload, nobody knows here how the sign-in ended. */
const problemFrom = (params: URLSearchParams): Problem => {
  const code = params.get('error');
  if (code === null && !params.has('token')) return 'unknown';
  return code === 'cancelled' || code === 'expired' || code === 'unavailable' ? code : 'failed';
};

const TEXT: Record<Problem, {title: TKey; body: TKey}> = {
  cancelled: {title: 'account.returnPage.cancelled', body: 'account.returnPage.cancelledBody'},
  expired: {title: 'account.returnPage.expired', body: 'account.returnPage.expiredBody'},
  unavailable: {title: 'account.returnPage.unavailable', body: 'account.returnPage.unavailableBody'},
  failed: {title: 'account.returnPage.failed', body: 'account.returnPage.failedBody'},
  noAnswer: {title: 'account.returnPage.noAnswer', body: 'account.returnPage.noAnswerBody'},
  unknown: {title: 'account.returnPage.unknown', body: 'account.returnPage.unknownBody'},
};

/** Let the open app stop waiting. It only listens if the state is its own. */
function announceEnd(state: string): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(ACCOUNT_CHANNEL);
  channel.postMessage({type: 'openbook-account-ended', state} satisfies SignInEndedMessage);
  channel.close();
}

/**
 * Where the browser comes back to after a web sign-in, with `#token=…&state=…` or
 * `#error=…`. In a separate window it hands the token to the open app, waits for the
 * answer and closes. In the app's own tab it hands the token over through storage
 * and goes back to where the person was. No account provider may mount here: it
 * would take the token itself.
 */
export const SignInReturn: React.FC = () => {
  const [outcome, setOutcome] = useState<Outcome>({kind: 'working'});
  const [separate, setSeparate] = useState(false);
  const arrival = useRef<{params: URLSearchParams; inWindow: boolean; back: string} | null>(null);

  useEffect(() => {
    // Read all of this once, also when the effect runs twice, and take the fragment out
    // of the address at once.
    const again = arrival.current !== null;
    const {params, inWindow, back} = arrival.current ??= {
      params: new URLSearchParams(window.location.hash.replace(/^#/, '')),
      inWindow: isSeparateWindow(),
      back: returnUrl(),
    };
    history.replaceState(null, '', window.location.pathname);
    const token = params.get('token') ?? '';
    const state = params.get('state') ?? '';
    setSeparate(inWindow);

    if (!token || !state) {
      if (state && inWindow) announceEnd(state);
      setOutcome({kind: problemFrom(params)});
      return;
    }
    if (!inWindow) {
      if (again) return; // already on the way back
      handoffAccountToken(token, state, 'storage');
      forgetReturnPlace();
      window.location.replace(back);
      return;
    }
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(ACCOUNT_CHANNEL);
    channel?.addEventListener('message', (event) => {
      if (!isSignInResult(event.data, state)) return;
      window.clearTimeout(timer);
      setOutcome(event.data.ok ? {kind: 'done', name: event.data.name} : {kind: 'failed'});
      if (event.data.ok) window.close();
    });
    const timer = window.setTimeout(() => setOutcome({kind: 'noAnswer'}), ANSWER_TIMEOUT_MS);
    handoffAccountToken(token, state, 'broadcast');
    return () => {
      window.clearTimeout(timer);
      channel?.close();
    };
  }, []);

  return (
    <I18nProvider>
      <ReturnView outcome={outcome} separate={separate} />
    </I18nProvider>
  );
};

const ReturnView: React.FC<{outcome: Outcome; separate: boolean}> = ({outcome, separate}) => {
  const {t} = useTranslation();
  const working = outcome.kind === 'working';
  const button = useRef<HTMLButtonElement>(null);
  let title: string;
  let body: string | null;
  if (outcome.kind === 'working') {
    title = t('account.returnPage.working');
    body = null;
  } else if (outcome.kind === 'done') {
    title = outcome.name ? t('account.returnPage.done', {name: outcome.name}) : t('account.returnPage.doneNoName');
    body = t('account.returnPage.doneBody');
  } else {
    title = t(TEXT[outcome.kind].title);
    body = t(TEXT[outcome.kind].body);
  }

  useEffect(() => {
    document.title = `${title} · OpenBook`;
  }, [title]);
  useEffect(() => {
    if (!working) button.current?.focus();
  }, [working]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
      <div className="flex w-full max-w-sm flex-col items-center text-center">
        <OpenBookLogo size={48} title={null} />
        <div role="status" aria-busy={working} className="mt-5 w-full">
          <h1 className="text-lg font-semibold [overflow-wrap:anywhere]">
            {working && <Loader2 className="mr-2 inline size-4 animate-spin align-[-2px] text-muted-foreground motion-reduce:hidden" aria-hidden />}
            {title}
          </h1>
          {body && <p className="mt-1.5 text-sm text-muted-foreground">{body}</p>}
        </div>
        {!working && (
          <Button
            ref={button}
            type="button"
            variant={separate ? 'outline' : 'default'}
            className="mt-5 h-9"
            onClick={() => {
              if (separate) window.close();
              else window.location.replace(returnUrl());
            }}
          >
            {t(separate ? 'account.returnPage.close' : 'account.returnPage.back')}
          </Button>
        )}
      </div>
    </main>
  );
};
