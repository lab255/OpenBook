import {act, cleanup, render} from '@testing-library/react';
import {afterEach, expect, test, vi} from 'vitest';
import {setIdentityToken, type DataClient, type StoredPage} from '@book.dev/sdk';
import {sendUnsavedEdits} from '@/lib/pageSaveStatus';
import {personLeft} from '@/lib/person';
import type {PageDocumentProps} from '../pageChrome';

let props: PageDocumentProps;
let client: DataClient;
const {noop, closePage} = vi.hoisted(() => ({noop: () => {}, closePage: vi.fn()}));
vi.mock('@/data', () => ({useData: () => client}));
vi.mock('@/providers', () => ({
  clearLastPage: noop,
  useConfirm: () => noop,
  usePreferences: () => ({preferences: {general: {confirmOnTrash: false}}}),
  useTranslation: () => ({t: (key: string) => key}),
  useNavigation: () => ({pages: [], deletePage: noop, setPageHint: noop, closePage, selectPage: noop}),
}));
vi.mock('@/lib/pageIcon', () => ({hydratePageIcons: () => {}, usePageIcon: () => null, writePageIcon: () => {}}));
vi.mock('@/components/database/DatabaseView', () => ({DatabaseView: () => null}));
vi.mock('../BlockPageDocument', () => ({default: (value: PageDocumentProps) => { props = value; return null; }}));
import ConnectedPageDocument from '../ConnectedPageDocument';

const identity = (sub: string) => `${btoa('{}')}.${btoa(JSON.stringify({iss: 'i', sub}))}.s`;
const signIn = (sub: string | null) => act(async () => { setIdentityToken(null); personLeft(); if (sub) setIdentityToken(identity(sub)); });

/** A page whose title was changed by `who`, but not saved: the library can't be reached. */
async function renamedBy(who: string | null, connectionBaseUrl?: string) {
  await signIn(who);
  const page = {id: 'p', rev: 1, contentEpoch: 1, name: 'Before', data: {editorjs: {blocks: []}, values: [], names: []}, properties: {}, updatedAt: 't1'} as unknown as StoredPage;
  const renamePage = vi.fn(async (_id: string, name: string | null): Promise<StoredPage> => ({...page, name, rev: 2}));
  renamePage.mockRejectedValueOnce(new Error('offline'));
  client = {getPage: async () => page, renamePage, subscribePage: () => noop, connectionBaseUrl} as unknown as DataClient;
  const view = render(<ConnectedPageDocument pageId="p" />);
  await act(async () => { await props.onLoad!(); });
  vi.useFakeTimers();
  act(() => { props.onTitleChange!('After'); });
  await act(async () => { await vi.advanceTimersByTimeAsync(700); });
  expect(renamePage).toHaveBeenCalledOnce();
  renamePage.mockClear();
  return {page, renamePage, view, wait: () => act(async () => { await vi.advanceTimersByTimeAsync(30_000); })};
}
afterEach(async () => { vi.useRealTimers(); cleanup(); await signIn(null); });
const elsewhere = 'https://books.example';

test('a title stays with the person who typed it: nobody else saves it, and they do once they are back', async () => {
  const {renamePage, wait} = await renamedBy('mira', elsewhere);
  await signIn('noor');
  await wait();
  expect(renamePage).not.toHaveBeenCalled();
  expect(props.title).toBe('After');
  await signIn('mira');
  await wait();
  expect(renamePage.mock.calls).toEqual([['p', 'After']]);
});

test('nor when somebody else leaves the page or the app', async () => {
  const {renamePage, view} = await renamedBy('mira', elsewhere);
  await signIn('noor');
  sendUnsavedEdits();
  await act(async () => { view.unmount(); });
  expect(renamePage).not.toHaveBeenCalled();
});

test('nor while an earlier try to save it is still under way', async () => {
  const {renamePage, view} = await renamedBy('mira', elsewhere);
  renamePage.mockReturnValue(new Promise(() => {}));
  act(() => { props.onTitleChange!('Later'); });
  await act(async () => { await vi.advanceTimersByTimeAsync(700); });
  expect(renamePage).toHaveBeenCalledOnce();
  await signIn('noor');
  await act(async () => { view.unmount(); });
  expect(renamePage).toHaveBeenCalledOnce();
});

test('a title typed while nobody was signed in is saved by who signs in, and is theirs from then on', async () => {
  const first = await renamedBy(null, elsewhere);
  await signIn('mira');
  await first.wait();
  expect(first.renamePage.mock.calls).toEqual([['p', 'After']]);
  first.view.unmount();
  vi.useRealTimers();

  const second = await renamedBy(null, elsewhere);
  second.renamePage.mockRejectedValue(new Error('offline'));
  await signIn('mira');
  await second.wait();
  second.renamePage.mockClear();
  await signIn('noor');
  await second.wait();
  expect(second.renamePage).not.toHaveBeenCalled();
});

test('a title goes with the discarded text', async () => {
  const {page, renamePage, wait} = await renamedBy('mira', elsewhere);
  await signIn('noor');
  act(() => { props.onDiscard!({...page, name: 'Saved'}); });
  expect(props.title).toBe('Saved');
  await wait();
  await signIn('mira');
  await wait();
  expect(renamePage).not.toHaveBeenCalled();
  act(() => { props.onTitleChange!('Next'); });
  await wait();
  expect(renamePage.mock.calls).toEqual([['p', 'Next']]);
});

test('the page closes when it can’t be opened after that, and the title isn’t sent', async () => {
  const {renamePage, view} = await renamedBy('mira', elsewhere);
  await signIn('noor');
  closePage.mockClear();
  act(() => { props.onDiscard!(null); });
  expect(closePage).toHaveBeenCalledWith('p');
  await signIn('mira');
  await act(async () => { view.unmount(); });
  expect(renamePage).not.toHaveBeenCalled();
});

test('in the library kept on this device a title is saved whoever is signed in', async () => {
  const {renamePage, wait} = await renamedBy('mira');
  await signIn('noor');
  await wait();
  expect(renamePage.mock.calls).toEqual([['p', 'After']]);
});
