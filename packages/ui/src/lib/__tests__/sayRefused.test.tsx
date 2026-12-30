import {act, cleanup, render, screen} from '@testing-library/react';
import {afterEach, expect, it, vi} from 'vitest';
import {Dialog, DialogContent, DialogTitle} from '@/components/ui/dialog';
import {ToastHost} from '@/components/ui/toast';
import {sayRefused} from '../sayRefused';

afterEach(() => { cleanup(); vi.useRealTimers(); });
const up = () => [...document.querySelectorAll('[data-toast-id]')].filter((toast) => !toast.hasAttribute('inert')).length;

it('leaves as soon as a dialog opens', async () => {
  const app = (open: boolean) => <><ToastHost /><Dialog open={open}><DialogContent aria-describedby={undefined}><DialogTitle>Settings</DialogTitle></DialogContent></Dialog></>;
  const {rerender} = render(app(false));
  await act(async () => sayRefused('You can only read this page.'));
  expect(screen.getByText('You can only read this page.')).toBeTruthy();
  await act(async () => { document.body.append(document.createElement('div')); });
  expect(up()).toBe(1);
  await act(async () => rerender(app(true)));
  expect(up()).toBe(0);
});

it('leaves by itself after four seconds', () => {
  vi.useFakeTimers();
  render(<ToastHost />);
  act(() => sayRefused('No.'));
  act(() => { vi.advanceTimersByTime(3_900); });
  expect(up()).toBe(1);
  act(() => { vi.advanceTimersByTime(200); });
  expect(up()).toBe(0);
});
