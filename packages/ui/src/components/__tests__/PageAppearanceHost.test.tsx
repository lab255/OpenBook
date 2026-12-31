import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import type {DataClient} from '@book.dev/sdk';
import {DataProvider} from '@/data';
import {hydratePageIcons, isIconStored, writePageIcon} from '@/lib/pageIcon';
import {PageAppearanceHost} from '../PageAppearanceHost';
import {ToastHost} from '../ui/toast';

afterEach(cleanup);
const setup = () => {
  const setPageProperties = vi.fn<(id: string, properties: object) => Promise<unknown>>(async () => { throw new Error('403'); });
  render(<DataProvider client={{setPageProperties} as unknown as DataClient}><PageAppearanceHost /><ToastHost /></DataProvider>);
  return setPageProperties;
};
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 300)); });

it('says that an icon was refused, and tries it again when asked to', async () => {
  const send = setup();
  await act(async () => writePageIcon('a', '🍎'));
  expect(isIconStored('a', '🍎')).toBe(false);
  screen.getByText('The icon couldn’t be saved');
  send.mockResolvedValue(null);
  await act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Try again'})); });
  expect(send).toHaveBeenLastCalledWith('a', {sys_icon: '🍎'});
  expect(isIconStored('a', '🍎')).toBe(true);
  await settle();
  expect(screen.queryByText('The icon couldn’t be saved')).toBeNull();
});

it('says nothing about an old icon that only this device had', async () => {
  const send = setup();
  localStorage.setItem('openbook.icon.old', '🍇');
  await act(async () => hydratePageIcons([{id: 'old', icon: null}]));
  expect(send).toHaveBeenCalledWith('old', {sys_icon: '🍇'});
  await settle();
  expect(screen.queryByText('The icon couldn’t be saved')).toBeNull();
});

it('doesn’t put a refused icon over one that somebody chose since', async () => {
  const send = setup();
  await act(async () => writePageIcon('b', '🍎'));
  act(() => hydratePageIcons([{id: 'b', icon: '🍐'}]));
  await act(async () => { fireEvent.click(screen.getByRole('button', {name: 'Try again'})); });
  expect(send).toHaveBeenCalledTimes(1);
});
