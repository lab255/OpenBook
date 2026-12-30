import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {useRef} from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import OnboardingNudge from '@/components/OnboardingNudge';

const setHud = vi.hoisted(() => vi.fn());
vi.mock('@/providers', () => ({
  useAccount: () => ({connected: false, accounts: []}),
  useHud: () => ({setHud}),
  usePlatformCapabilities: () => ({servedSameOrigin: false}),
  useTheme: () => ({appearance: {sidebar: 'default'}}),
  useTranslation: () => ({t: (key: string) => key}),
}));
vi.mock('@/lib/networkView', () => ({useNetworkViewOnly: () => false}));

/** The card is 118 high and the line 36, each with 12 of margin. The list has the rest. */
let height = 0;
let resized: () => void;
const nudge = () => document.querySelector<HTMLElement>('[data-onboarding-nudge]');
const size = () => (nudge() ? nudge()!.dataset.onboardingNudge! : 'none');
const own = () => ({card: 130, line: 48, none: 0})[size()] ?? 130;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { constructor(fit: () => void) { resized = fit; } observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'list' ? height - own() : own() - 12;
  });
});
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Sidebar() {
  const list = useRef<HTMLDivElement>(null);
  return <><div ref={list} data-testid="list" /><OnboardingNudge list={list} /></>;
}
const resize = (to: number) => act(() => { height = to; resized(); });

it('is one line, or goes, where the page list would have less than three rows', () => {
  height = 400;
  render(<Sidebar />);
  expect(size()).toBe('card');
  const seen = [260, 250, 249, 168, 167, 60, 168, 249, 250].map((to) => { resize(to); return size(); });
  expect(seen).toEqual(['card', 'card', 'line', 'line', 'none', 'none', 'line', 'line', 'card']);
});

it('has the right size when it first shows', () => {
  height = 200;
  render(<Sidebar />);
  expect(size()).toBe('line');
});

it('opens the sign-in from the line, and can be dismissed there', () => {
  height = 200;
  render(<Sidebar />);
  fireEvent.click(screen.getByText('account.nudge.line'));
  expect(setHud).toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText('account.nudge.dismiss'));
  expect(size()).toBe('none');
});
