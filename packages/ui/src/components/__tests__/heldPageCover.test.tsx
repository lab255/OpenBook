import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {setIdentityToken} from '@book.dev/sdk';
import {personLeft} from '@/lib/person';
import HeldPageCover from '../HeldPageCover';

const account = vi.hoisted(() => ({current: null as Record<string, unknown> | null}));
vi.mock('@/providers', () => ({
  useOptionalAccount: () => account.current,
  useTranslation: () => ({t: (key: string, vars?: {name?: string}) => vars?.name ? `${key}:${vars.name}` : key}),
}));
const signIn = vi.fn(), setActiveAccount = vi.fn(), discard = vi.fn();
const mira = {id: 'a', subject: 'i#mira', email: 'mira@example.com'}, noor = {id: 'b', subject: 'i#noor', email: 'noor@example.com'};
const using = (accounts: object[], activeAccountId: string | null) => { account.current = {accounts, activeAccountId, signInPending: false, signIn, setActiveAccount}; };
const jws = (sub: string) => `${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;
const buttons = () => screen.getAllByRole('button').map((button) => button.textContent);
afterEach(() => { cleanup(); act(() => { setIdentityToken(null); personLeft(); }); vi.clearAllMocks(); });

it('says whose changes they are, and offers that account while it is on this device', () => {
  setIdentityToken(jws('noor'));
  using([mira, noor], 'b');
  render(<HeldPageCover typedBy="i#mira" onDiscard={discard} />);
  expect(screen.getByRole('heading').textContent).toBe('unsaved.coverTitleBy:mira@example.com');
  expect(buttons()).toEqual(['account.switcher.switchTo:mira@example.com', 'unsaved.discardChanges']);
  fireEvent.click(screen.getAllByRole('button')[0]);
  expect(setActiveAccount).toHaveBeenCalledExactlyOnceWith('a');
  fireEvent.click(screen.getAllByRole('button')[1]);
  expect(discard).toHaveBeenCalledExactlyOnceWith('mira@example.com');
});

it('offers to sign in when nobody is, and names nobody it doesn’t know', () => {
  using([], null);
  render(<HeldPageCover typedBy="i#mira" onDiscard={discard} />);
  expect(screen.getByRole('heading').textContent).toBe('unsaved.coverTitle');
  expect(buttons()).toEqual(['account.reauth.again', 'unsaved.discardChanges']);
  fireEvent.click(screen.getAllByRole('button')[0]);
  expect(signIn).toHaveBeenCalledOnce();
});

it('has only Discard for somebody else when that account is gone', () => {
  setIdentityToken(jws('noor'));
  using([noor], 'b');
  render(<HeldPageCover typedBy="i#mira" onDiscard={discard} />);
  expect(buttons()).toEqual(['unsaved.discardChanges']);
});
