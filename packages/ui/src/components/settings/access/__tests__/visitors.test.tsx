import {useCallback, useState} from 'react';
import {cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import type {AccessSummary, AddressGate, DataClient, InstanceConfig, InstanceInfo} from '@book.dev/sdk';
import {DataProvider} from '@/data/DataProvider';
import {I18nProvider} from '@/providers';
import {Visitors} from '../Visitors';

const NONE = {pages: 0, rows: 0};
const pages = (n: number, rows = 0) => ({pages: n, rows});
type By = NonNullable<AccessSummary['pagesBy']>;

/** A library and the gate of its web address, as they are and not as they are shown. */
function library({info, by, gate = null, ...rest}: {info?: Partial<InstanceInfo>; by?: Partial<By> | null; gate?: AddressGate; summary?: Partial<AccessSummary> | null; network?: 'on' | 'off'} = {}) {
  const at = {
    info: {ownerSubject: 'o', claimed: true, guestAccess: 'read', defaultVisibility: 'members', usualBefore: null, you: {kind: 'user', subject: 'o', verifiedVia: 'jws'}, ...info} as InstanceInfo,
    summary: rest.summary === null ? null : {
      ownerSubject: 'o', members: [], pageGrants: [], openPages: [], forms: [], membersFollowLibrary: false, trustedIssuers: [], emailAuthority: null, closedPages: 0,
      agents: {enabled: false, remote: false, edits: 'suggest', directPages: [], tokens: []},
      ...(by !== null && {pagesBy: {usual: pages(14), public: pages(2), authenticated: NONE, members: NONE, restricted: NONE, ...by}}),
      ...rest.summary,
    } as unknown as AccessSummary,
    gate,
  };
  const save = vi.fn(async (policy: Partial<InstanceConfig>) => {
    at.info = {...at.info, ...policy} as InstanceInfo;
    return at.info;
  });
  const open = vi.fn(async (): Promise<AddressGate> => (at.gate = 'published'));
  const client = {getInstanceInfo: async () => structuredClone(at.info), getAccessSummary: async () => structuredClone(at.summary), setInstancePolicy: save} as unknown as DataClient;
  const Shown = () => {
    const [now, setNow] = useState({...at});
    const again = useCallback(async () => setNow({...at}), []);
    return <Visitors info={now.info} summary={now.summary} host="garden.example" network={rest.network ?? null} again={again} web={{gate: now.gate, loading: false, read: async () => at.gate, set: open}} />;
  };
  render(<I18nProvider><DataProvider client={client}><Shown /></DataProvider></I18nProvider>);
  return {at, save, open};
}
const radio = (name: string) => screen.getByText(name).closest('[role=radio]')!;
const marked = () => screen.queryAllByRole('radio').filter((one) => one.getAttribute('aria-checked') === 'true').map((one) => one.getAttribute('data-value'));
const question = () => [...screen.getByRole('group').querySelectorAll('p')].map((p) => p.textContent);
const go = (name: string) => fireEvent.click(within(screen.getByRole('group')).getByRole('button', {name}));
const BACK = 'The pages keep their own settings, so you can bring this back by choosing again.';

afterEach(cleanup);

it('asks before every page opens, and marks the choice only once it is made', async () => {
  const {save} = library();
  expect(marked()).toEqual(['shared']);
  fireEvent.click(radio('Every page'));
  expect(question()).toEqual(['Change to “Every page”?', 'Anyone can open all 16 pages.']);
  expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Cancel'}));
  expect(marked()).toEqual(['shared']);
  expect(save).not.toHaveBeenCalled();
  go('Change access');
  await waitFor(() => expect(marked()).toEqual(['every']));
  expect(save).toHaveBeenCalledWith({guestAccess: 'read', defaultVisibility: 'public'});
  expect(screen.queryByRole('group')).toBeNull();
});

it('names who loses access before “Nothing”, and changes nothing when that is cancelled', async () => {
  const {save} = library({info: {defaultVisibility: 'public'}});
  fireEvent.click(radio('Nothing'));
  expect(question()).toEqual([
    'Close this library to people who aren’t signed in?', 'People who aren’t signed in can no longer open the 14 pages that follow the library.', 'They can no longer open the 2 pages shared by link.',
    'People with an OpenBook account who aren’t members can no longer open those pages either. Members and people you added keep them.', BACK,
  ]);
  go('Cancel');
  expect(screen.queryByRole('group')).toBeNull();
  expect(marked()).toEqual(['every']);
  expect(save).not.toHaveBeenCalled();
});

it('doesn’t ask when nobody loses anything', async () => {
  const {save} = library({by: {public: NONE}});
  fireEvent.click(radio('Nothing'));
  await waitFor(() => expect(marked()).toEqual(['nothing']));
  expect(save).toHaveBeenCalledTimes(1);
});

it('writes nothing for the choice that holds', () => {
  const {save} = library({info: {guestAccess: 'write'}});
  fireEvent.click(radio('Only pages shared by link'));
  expect(screen.queryByRole('group')).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it('opens the web address too, after saying whom it lets in', async () => {
  const {save, open} = library({gate: 'restricted', summary: {agents: {enabled: true, remote: true, edits: 'suggest', directPages: [], tokens: [{id: 't', remote: true}]} as never}});
  expect(marked()).toEqual(['nothingAtAddress']);
  expect(radio('Nothing at the web address').textContent).toContain('Everyone signs in at garden.example.');
  fireEvent.click(radio('Only pages shared by link'));
  expect(question()).toEqual(['Let people reach garden.example without signing in?', 'Anyone with the link can open the 2 pages shared by link.', 'Connected apps can use this address.']);
  go('Open web address');
  await waitFor(() => expect(marked()).toEqual(['shared']));
  expect(open).toHaveBeenCalledTimes(1);
  expect(save.mock.calls.every(([policy]) => policy.defaultVisibility === 'members')).toBe(true);
});

it('says so when the web address stays closed, and doesn’t claim it is open', async () => {
  const {open} = library({gate: 'restricted'});
  open.mockResolvedValue('restricted');
  fireEvent.click(radio('Only pages shared by link'));
  go('Open web address');
  expect((await screen.findByRole('alert')).textContent).toBe('The web address still asks everyone to sign in. Try again.');
  expect(marked()).toEqual(['nothingAtAddress']);
});

it('names the network only while it is on', () => {
  library({gate: 'restricted', network: 'on'});
  expect(radio('Nothing at the web address').textContent).toContain('On this network, people who aren’t signed in can open the pages shared by link.');
  cleanup();
  library({gate: 'restricted', network: 'off'});
  expect(radio('Nothing at the web address').textContent).not.toContain('network');
});

it('saves nothing when more would open than was said, and asks again with what holds now', async () => {
  const {at, save} = library();
  fireEvent.click(radio('Every page'));
  at.summary = {...at.summary!, pagesBy: {...at.summary!.pagesBy!, usual: pages(20)}};
  go('Change access');
  expect((await screen.findByRole('alert')).textContent).toBe('Something changed in the meantime. Check what holds now, then choose again.');
  expect(save).not.toHaveBeenCalled();
  expect(question()).toEqual(['Change to “Every page”?', 'Anyone can open all 22 pages.']);
  go('Change access');
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
});

it('has its own answer for a choice that is gone by now', async () => {
  const {at, save} = library();
  fireEvent.click(radio('Every page'));
  // An older server doesn't remember this usual access for the way back.
  at.info = {...at.info, defaultVisibility: 'restricted', usualBefore: undefined};
  go('Change access');
  expect((await screen.findByRole('alert')).textContent).toBe('This can’t be chosen any more. What holds now is shown here.');
  expect(screen.queryByRole('group')).toBeNull();
  expect(radio('Every page').getAttribute('aria-disabled')).toBe('true');
  expect(save).not.toHaveBeenCalled();
});

it('claims nothing and opens nothing while the web address can’t be read', async () => {
  const {save} = library({gate: 'unread'});
  expect(marked()).toEqual([]);
  expect(screen.getByRole('alert').textContent).toContain('OpenBook couldn’t check who the web address lets in.');
  for (const name of ['Only pages shared by link', 'Every page']) {
    expect(radio(name).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(radio(name));
  }
  expect(screen.queryByRole('group')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('combobox', {name: 'New pages are open to'}).disabled).toBe(true);
  fireEvent.click(radio('Nothing'));
  go('Close library');
  await waitFor(() => expect(save).toHaveBeenCalledWith({guestAccess: 'off', defaultVisibility: 'members'}));
});

it('shows what an older setting left until something else is chosen', async () => {
  const {save} = library({info: {guestAccess: 'off', defaultVisibility: 'authenticated'}});
  expect(marked()).toEqual(['accounts']);
  fireEvent.click(radio('Nothing'));
  expect(question()).toEqual(['Close this library to people who aren’t signed in?', 'People with an OpenBook account who aren’t members can no longer open the 14 pages that follow the library. Members and people you added keep them.']);
  go('Close library');
  await waitFor(() => expect(marked()).toEqual(['nothing']));
  expect(save).toHaveBeenCalledWith({guestAccess: 'off', defaultVisibility: 'members'});
  expect(screen.queryByText('Nothing, but anyone with an OpenBook account opens every page')).toBeNull();
});

it('says under “Nothing” who still gets in', () => {
  library({info: {guestAccess: 'off'}, by: {authenticated: pages(1), public: NONE}, summary: {forms: [{id: 'f', kind: 'database', accepting: true, page: {id: 'p', name: 'P', trashed: false}}] as never}});
  expect(radio('Nothing').textContent).toBe('NothingMembers and people you added to a page can still sign in and open their pages. So can anyone with an OpenBook account, for 1 page. Links to forms keep working. You can turn them off in the database.');
});

it('counts nothing for a library that doesn’t say how many', () => {
  library({by: null});
  fireEvent.click(radio('Nothing'));
  expect(question()[1]).toBe('People who aren’t signed in can no longer open the pages shared by link.');
});

it('turns comments off without touching what can be opened', async () => {
  const {save} = library({info: {guestAccess: 'write'}, gate: 'restricted'});
  const comments = screen.getByRole('switch', {name: /They can also comment/});
  expect(comments.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(comments);
  await waitFor(() => expect(save).toHaveBeenCalledWith({guestAccess: 'read', defaultVisibility: 'members'}));
  // Comments on shared pages only aren't offered again.
  await waitFor(() => expect(screen.queryByRole('switch')).toBeNull());
  expect(marked()).toEqual(['nothingAtAddress']);
});

it('offers a library without an owner what applies to it', () => {
  library({info: {ownerSubject: null, claimed: false, guestAccess: 'write'}, summary: null});
  expect(marked()).toEqual(['every']);
  expect(screen.queryByText('Only pages shared by link')).toBeNull();
  expect(screen.getByRole('switch', {name: /They can also change pages/})).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
  fireEvent.click(radio('Nothing'));
  expect(question()).toContain('People who aren’t signed in can no longer open any page.');
});

it('shows it to somebody who isn’t the owner, without a control', () => {
  library({info: {you: {kind: 'user', subject: 'admin', verifiedVia: 'jws'} as InstanceInfo['you'], youRole: 'admin'}});
  expect(screen.queryAllByRole('radio')).toEqual([]);
  expect(screen.getByText('Only pages shared by link')).toBeTruthy();
  expect(screen.getByText('Only the library’s owner can change this.')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('combobox').disabled).toBe(true);
});

it('asks before members lose the pages that follow the library', async () => {
  const {save} = library();
  fireEvent.click(screen.getByRole('combobox', {name: 'New pages are open to'}));
  // What an older setting allows isn't offered.
  expect(screen.getAllByRole('option').map((one) => one.textContent)).toEqual(['Members of this library', 'Only people I add']);
  fireEvent.click(screen.getByRole('option', {name: 'Only people I add'}));
  expect(question()).toEqual(['Change to “Only people I add”?', 'Members can no longer open the 14 pages that follow the library. Admins and people you added keep them.']);
  expect(save).not.toHaveBeenCalled();
  go('Change access');
  await waitFor(() => expect(save).toHaveBeenCalledWith({guestAccess: 'read', defaultVisibility: 'restricted'}));
});
