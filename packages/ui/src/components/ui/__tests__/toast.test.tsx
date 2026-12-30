import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {exitFallbackMs, spring} from '@/lib/springs';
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
    expect(screen.getByText('Moved to trash').closest<HTMLElement>('[data-toast-id]')?.hasAttribute('inert')).toBe(true);
    // Still there when the fade ends, so a late frame can't cut it short.
    act(() => void vi.advanceTimersByTime(spring.moderate.exit.duration * 1000));
    expect(screen.getByText('Moved to trash').closest<HTMLElement>('[data-toast-id]')?.style.animationDuration).toBe('0.12s');
    act(() => void vi.advanceTimersByTime(100));
    expect(screen.queryByText('Moved to trash')).toBeNull();
  });

  it('returns focus before Undo becomes inert and resumes other toasts', () => {
    render(<><button>Previous</button><ToastHost /></>);
    act(() => {
      showToast({message: 'Saved', durationMs: 1000});
      showToast({message: 'Moved', actionLabel: 'Undo'});
    });
    const previous = screen.getByText('Previous');
    previous.focus();
    const undo = screen.getByText('Undo');
    undo.focus();
    act(() => void vi.advanceTimersByTime(2000));
    expect(screen.getByText('Saved')).toBeTruthy();
    fireEvent.click(undo);
    expect(document.activeElement).toBe(previous);
    act(() => void vi.runAllTimers());
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('stays, without a close button, until what it leads to is there', () => {
    render(<ToastHost />);
    const onAction = vi.fn();
    let id = 0;
    act(() => { id = showToast({message: 'Not saved', actionLabel: 'Show', onAction, durationMs: Infinity, keep: true}); });
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Show']);
    fireEvent.click(screen.getByText('Show'));
    act(() => void vi.runAllTimers());
    expect(onAction).toHaveBeenCalledOnce();
    expect(screen.getByText('Not saved')).toBeTruthy();
    act(() => dismissToast(id));
    act(() => void vi.runAllTimers());
    expect(screen.queryByText('Not saved')).toBeNull();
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
    act(() => void vi.advanceTimersByTime(exitFallbackMs(spring.moderate)));
    expect(screen.queryByText('Link copied')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});
