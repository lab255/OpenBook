import type React from 'react';
import {act, cleanup, fireEvent, render, screen, waitFor} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {HttpDataClient} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {I18nProvider} from '@/providers';
import {RowValueCell} from '../database/RowValueCell';

const showToast = vi.hoisted(() => vi.fn());
vi.mock('@/components/ui/toast', async (original) => ({...await original<object>(), showToast}));
import NetworkViewBar from '../NetworkViewBar';

const BAR = 'View only on this network. To edit or comment, ask the owner for the web address.';
const NOT_SAVED = 'Not saved. On this network the library can only be viewed.';

/** `viewOnly` as the server reports it; it may also only refuse. */
function library({says, refuses, children}: {says: boolean; refuses: boolean; children?: React.ReactNode}) {
  const fetchImpl = async (_: string, init: RequestInit = {}) => (init.method ?? 'GET') === 'GET'
    ? Response.json({you: {verifiedVia: 'guest'}, ownerSubject: null, guestAccess: 'write', networkViewOnly: says || undefined})
    : refuses ? Response.json({error: 'View only.', code: 'network-view-only'}, {status: 403}) : Response.json({});
  const client = new HttpDataClient('http://mac.local:4319', undefined, {fetchImpl: fetchImpl as never});
  render(<I18nProvider><DataProvider client={client}><NetworkViewBar />{children}</DataProvider></I18nProvider>);
  return client;
}
const change = (client: HttpDataClient) => act(async () => { await client.renamePage('p', 'New').catch(() => {}); });

afterEach(() => { cleanup(); showToast.mockClear(); });

it('says so for as long as the library is open, without a word about saving', async () => {
  library({says: true, refuses: true});
  expect((await screen.findByRole('status')).textContent).toBe(BAR);
  expect(showToast).not.toHaveBeenCalled();
});

it('says once that a change was not saved, and from then on that it is view only', async () => {
  const client = library({says: false, refuses: true});
  expect(screen.queryByRole('status')).toBeNull();
  await change(client);
  await change(client);
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe(BAR));
  expect(showToast).toHaveBeenCalledExactlyOnceWith({message: NOT_SAVED});
});

it('marks a database cell that holds what was not saved, and leaves the text there', async () => {
  const cell = (id: string, type: 'text' | 'checkbox', value: unknown) =>
    <RowValueCell rowId="r" property={{id, name: id, type}} value={value} onChange={() => {}} />;
  const client = library({says: false, refuses: true, children: <>{cell('typed', 'text', 'Read')}{cell('other', 'text', 'Same')}{cell('done', 'checkbox', true)}</>});
  const [typed, other] = screen.getAllByRole<HTMLInputElement>('textbox');
  expect(typed.readOnly).toBe(false);
  fireEvent.change(typed, {target: {value: 'Lost?'}});
  await change(client);
  await waitFor(() => expect(typed.getAttribute('aria-invalid')).toBe('true'));
  expect([typed.value, typed.title, typed.readOnly]).toEqual(['Lost?', NOT_SAVED, true]);
  expect([other.getAttribute('aria-invalid'), other.readOnly]).toEqual([null, true]);
  expect(document.querySelector('input[type=checkbox]')!.closest('[inert]')).not.toBeNull();
});

it('is not there for a library that can be changed', async () => {
  const client = library({says: false, refuses: false});
  await change(client);
  expect(screen.queryByRole('status')).toBeNull();
  expect(showToast).not.toHaveBeenCalled();
});
