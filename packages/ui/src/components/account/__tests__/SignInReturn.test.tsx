import React from 'react';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {SignInReturn} from '../SignInReturn';
import {ACCOUNT_CHANNEL, ACCOUNT_HANDOFF_KEY} from '@/providers/AccountProvider';
import {SIGN_IN_WINDOW} from '@/lib/signInReturn';

/** Everybody on a channel except the sender, as in a browser, but at once. */
class Channel {
  static open: Channel[] = [];
  private listeners: Array<(event: {data: unknown}) => void> = [];
  constructor(readonly name: string) {
    Channel.open.push(this);
  }
  addEventListener(_type: string, listener: (event: {data: unknown}) => void): void {
    this.listeners.push(listener);
  }
  postMessage(data: unknown): void {
    for (const other of Channel.open) if (other !== this && other.name === this.name) other.listeners.forEach((l) => l({data}));
  }
  close(): void {
    Channel.open = Channel.open.filter((other) => other !== this);
  }
}

const replace = vi.fn();
const close = vi.fn();
let sent: Array<{type: string; token?: string; state?: string}>;
let app: Channel;

function arrive(fragment: string, {separate}: {separate: boolean}): void {
  window.name = separate ? SIGN_IN_WINDOW : '';
  vi.stubGlobal('location', {
    hash: fragment, pathname: '/account/callback', search: '', origin: 'https://app.example.test', replace,
  });
}
const open = async (): Promise<void> => {
  await act(async () => {
    render(<React.StrictMode><SignInReturn /></React.StrictMode>);
  });
};
const title = (): string | null => screen.getByRole('heading').textContent;

beforeEach(() => {
  localStorage.setItem('openbook.locale', 'en');
  Channel.open = [];
  vi.stubGlobal('BroadcastChannel', Channel);
  vi.spyOn(window, 'close').mockImplementation(close);
  vi.spyOn(history, 'replaceState').mockImplementation(() => undefined);
  sent = [];
  app = new Channel(ACCOUNT_CHANNEL);
  app.addEventListener('message', ({data}) => sent.push(data as (typeof sent)[number]));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  replace.mockClear();
  close.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  window.name = '';
});

describe('in the sign-in window', () => {
  const answer = (over: Record<string, unknown> = {}): Promise<void> => act(async () => {
    app.postMessage({type: 'openbook-account-result', state: 's1', ok: true, name: 'Mira Voss', ...over});
  });

  it('hands the token over, names the person once the app has signed them in, and closes', async () => {
    arrive('#token=t1&state=s1', {separate: true});
    await open();
    expect(history.replaceState).toHaveBeenCalledWith(null, '', '/account/callback');
    expect(sent[0]).toEqual({type: 'openbook-account-token', token: 't1', state: 's1'});
    expect(localStorage.getItem(ACCOUNT_HANDOFF_KEY)).toBeNull();
    expect(title()).toBe('Signing you in…');
    expect(close).not.toHaveBeenCalled();

    await answer({state: 'another sign-in'});
    expect(title()).toBe('Signing you in…');
    await answer();
    expect(title()).toBe('Signed in as Mira Voss');
    expect(close).toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
  });

  it('says so when the app refuses the token', async () => {
    arrive('#token=t1&state=s1', {separate: true});
    await open();
    await answer({ok: false, name: null});
    expect(title()).toBe('OpenBook couldn’t sign you in');
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', {name: 'Close window'}));
    expect(close).toHaveBeenCalled();
  });

  it('lets the app stop waiting when the sign-in was cancelled', async () => {
    arrive('#error=cancelled&state=s1', {separate: true});
    await open();
    expect(title()).toBe('Sign-in cancelled');
    expect(sent[0]).toEqual({type: 'openbook-account-ended', state: 's1'});
    expect(close).not.toHaveBeenCalled();
  });

  it('sends the person back when the app doesn\'t answer, and still takes a late answer', async () => {
    vi.useFakeTimers();
    arrive('#token=t1&state=s1', {separate: true});
    await open();
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(title()).toBe('OpenBook didn’t answer');
    await answer();
    expect(title()).toBe('Signed in as Mira Voss');
  });
});

describe('in the app\'s own tab', () => {
  it('leaves the token for the app and goes back to where the person was', async () => {
    sessionStorage.setItem('openbook.account.return', '/?page=p1#b2');
    arrive('#token=t1&state=s1&return=https://evil.test', {separate: false});
    await open();
    expect(JSON.parse(localStorage.getItem(ACCOUNT_HANDOFF_KEY) ?? '{}')).toEqual({type: 'openbook-account-token', token: 't1', state: 's1'});
    expect(replace.mock.calls).toEqual([['https://app.example.test/?page=p1#b2']]);
    expect(sessionStorage.getItem('openbook.account.return')).toBeNull();
  });

  it('knows its own tab also when another page opened it', async () => {
    sessionStorage.setItem('openbook.account.return', '/?page=p1');
    arrive('#token=t1&state=s1', {separate: true});
    vi.stubGlobal('opener', {});
    await open();
    expect(sent).toEqual([]);
    expect(replace.mock.calls).toEqual([['https://app.example.test/?page=p1']]);
  });

  it.each([
    ['#error=cancelled', 'Sign-in cancelled'],
    ['#error=expired', 'This sign-in has expired'],
    ['#error=unavailable', 'Sign-in isn’t available right now'],
    ['#error=<b>Call this number</b>', 'OpenBook couldn’t sign you in'],
    ['#token=t1', 'OpenBook couldn’t sign you in'],
    ['', 'Go back to OpenBook'], // reloaded: how it ended isn't known any more
  ])('explains %j and offers the way back', async (fragment, text) => {
    sessionStorage.setItem('openbook.account.return', '/?page=p1');
    arrive(fragment, {separate: false});
    await open();
    expect(title()).toBe(text);
    expect(localStorage.getItem(ACCOUNT_HANDOFF_KEY)).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    const back = screen.getByRole('button', {name: 'Back to OpenBook'});
    expect(document.activeElement).toBe(back);
    fireEvent.click(back);
    expect(replace).toHaveBeenCalledWith('https://app.example.test/?page=p1');
  });

  it('uses the language chosen in OpenBook', async () => {
    localStorage.setItem('openbook.locale', 'de');
    arrive('#error=cancelled', {separate: false});
    await open();
    expect((await screen.findByRole('heading')).textContent).toBe('Anmeldung abgebrochen');
  });
});
