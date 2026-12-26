import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {cleanup, render, waitFor} from '@testing-library/react';
import {SplitPane} from '@/components/SplitPane';

const nav = vi.hoisted(() => ({activeTabId: 'one', primaryPageId: 'home', splitOpen: true, closeSplit: vi.fn()}));

vi.mock('@/providers', () => ({
  useNavigation: () => ({
    ...nav,
    panes: [{id: 'primary', pageId: nav.primaryPageId}, {id: 'secondary', pageId: 'customise'}],
    focusedPaneId: 'secondary',
  }),
  useTranslation: () => ({t: (key: string) => key}),
}));
vi.mock('@/screens', () => ({ConnectedPageDocument: () => null, DataflowView: () => null, HomeScreen: () => null}));
vi.mock('@/components/PageActionsCluster', () => ({default: () => null}));
vi.mock('@/components/appearance/PageCustomiseBody', () => ({PageCustomiseBody: () => null}));
vi.mock('@/components/review/ReviewPaneBody', () => ({ReviewPaneBody: () => null}));
vi.mock('@/components/links/LinksPaneBody', () => ({LinksPaneBody: () => null}));
vi.mock('@/components/graph/GraphPaneBody', () => ({GraphPaneBody: () => null}));
vi.mock('@/components/history/HistoryPaneBody', () => ({HistoryPaneBody: () => null}));
vi.mock('@/components/AgentPanel', () => ({AgentPanel: () => null}));

const screenIs = (narrow: boolean) => vi.stubGlobal('matchMedia', () => ({
  matches: narrow, addEventListener: () => {}, removeEventListener: () => {},
}));

beforeEach(() => Object.assign(nav, {activeTabId: 'one', primaryPageId: 'home', splitOpen: true}));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); nav.closeSplit.mockClear(); });

it.each([
  ['closes in a narrow window when the page it covers changes', true, {primaryPageId: 'recipes'}, 1],
  ['stays open in a narrow window when another tab is chosen', true, {activeTabId: 'two', primaryPageId: 'recipes'}, 0],
  ['stays open beside the page on a wide screen', false, {primaryPageId: 'recipes'}, 0],
] as const)('%s', (_name, narrow, change, closed) => {
  screenIs(narrow);
  const {rerender} = render(<SplitPane />);
  Object.assign(nav, change);
  rerender(<SplitPane />);
  expect(nav.closeSplit).toHaveBeenCalledTimes(closed);
});

it('takes focus once the menu that opened it has closed, and gives it back to the menu\'s button', async () => {
  screenIs(true);
  nav.splitOpen = false;
  const {rerender} = render(<><button id="more">More</button><SplitPane /></>);
  const menu = document.body.appendChild(document.createElement('div'));
  menu.innerHTML = '<div role="menu" aria-labelledby="more"><div role="menuitem" tabindex="-1"></div></div>';
  const item = menu.querySelector<HTMLElement>('[role="menuitem"]')!;
  item.focus();
  nav.splitOpen = true;
  rerender(<><button id="more">More</button><SplitPane /></>);
  expect(document.activeElement).toBe(item);
  menu.remove();
  await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-split-pane]')));
  nav.splitOpen = false;
  rerender(<><button id="more">More</button><SplitPane /></>);
  expect(document.activeElement).toBe(document.getElementById('more'));
});
