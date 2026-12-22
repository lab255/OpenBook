import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {dismissToast, showToast, ToastHost} from '../toast';

describe('toast', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    act(() => void vi.runAllTimers());
    cleanup();
    vi.useRealTimers();
  });

  it('runs its action once, then fades out before it leaves', () => {
    const onAction = vi.fn();
    render(<ToastHost />);
    act(() => void showToast({message: 'Moved to trash', actionLabel: 'Undo', onAction, durationMs: Infinity}));
    const undo = screen.getByRole('button', {name: 'Undo'});
    fireEvent.click(undo);
    expect(onAction).toHaveBeenCalledOnce();
    expect(screen.getByText('Moved to trash').parentElement?.hasAttribute('inert')).toBe(true);
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.queryByText('Moved to trash')).toBeNull();
  });

  it('does not restart a leaving toast when the pointer leaves the stack', () => {
    const {container} = render(<ToastHost />);
    let id = 0;
    act(() => { id = showToast({message: 'Link copied', durationMs: 1000}); });
    const host = container.querySelector('[data-toast-host]')!;
    fireEvent.mouseEnter(host);
    act(() => void vi.advanceTimersByTime(5000));
    expect(screen.getByText('Link copied')).toBeTruthy();
    act(() => dismissToast(id));
    fireEvent.mouseLeave(host);
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.queryByText('Link copied')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
