import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {cleanup, fireEvent, render, waitFor} from '@testing-library/react';
import {RichTextEditor} from '@/blockeditor/RichTextEditor';
import {SplitPane} from '@/components/SplitPane';

const nav = vi.hoisted(() => ({activeTabId: 'one', primaryPageId: 'home', splitOpen: true, closeSplit: vi.fn()}));

const body = vi.hoisted(() => ({value: null as React.ReactNode}));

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
vi.mock('@/components/appearance/PageCustomiseBody', () => ({PageCustomiseBody: () => body.value}));
vi.mock('@/components/review/ReviewPaneBody', () => ({ReviewPaneBody: () => null}));
vi.mock('@/components/links/LinksPaneBody', () => ({LinksPaneBody: () => null}));
vi.mock('@/components/graph/GraphPaneBody', () => ({GraphPaneBody: () => null}));
vi.mock('@/components/history/HistoryPaneBody', () => ({HistoryPaneBody: () => null}));
vi.mock('@/components/AgentPanel', () => ({AgentPanel: () => null}));

const screenIs = (narrow: boolean) => vi.stubGlobal('matchMedia', () => ({
  matches: narrow, addEventListener: () => {}, removeEventListener: () => {},
}));

beforeEach(() => Object.assign(nav, {activeTabId: 'one', primaryPageId: 'home', splitOpen: true}));
beforeEach(() => { body.value = null; });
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

it('gives focus back to what had it before the command palette', async () => {
  screenIs(true);
  nav.splitOpen = false;
  const view = <><button id="before">Before</button><SplitPane /></>;
  const {rerender} = render(view);
  document.getElementById('before')!.focus();
  const palette = document.body.appendChild(document.createElement('div'));
  palette.innerHTML = '<div role="dialog"><input></div>';
  palette.querySelector('input')!.focus();
  nav.splitOpen = true;
  rerender(<><button id="before">Before</button><SplitPane /></>);
  palette.remove();
  await waitFor(() => expect(document.activeElement).toBe(document.querySelector('[data-split-pane]')));
  nav.splitOpen = false;
  rerender(<><button id="before">Before</button><SplitPane /></>);
  expect(document.activeElement).toBe(document.getElementById('before'));
});

const escape = (target: Element) => fireEvent.keyDown(target, {key: 'Escape'});

it('closes on Escape only where it covers the page', () => {
  screenIs(false);
  render(<SplitPane />);
  escape(document.querySelector('[data-split-pane]')!);
  expect(nav.closeSplit).not.toHaveBeenCalled();
  cleanup();
  screenIs(true);
  render(<SplitPane />);
  escape(document.querySelector('[data-split-pane]')!);
  expect(nav.closeSplit).toHaveBeenCalledTimes(1);
});

it.each([
  ['something open inside it', <button key="a" onKeyDown={(e) => e.preventDefault()} />],
  ['selected blocks', <button key="b" className="obe-row-selected" />],
  ['a comment that is not sent', <button key="c" data-unsent="" />],
  ['a form that is not sent', <form key="d"><input defaultValue="Ada" /><button type="button" /></form>],
])('leaves %s alone on Escape', (_name, content) => {
  screenIs(true);
  body.value = content;
  render(<SplitPane />);
  escape(document.querySelector('[data-split-pane] button:last-of-type:not([title])')!);
  expect(nav.closeSplit).not.toHaveBeenCalled();
});

it.each([{isComposing: true}, {isComposing: false, keyCode: 229}])('leaves Escape to an input method (%o)', (how) => {
  screenIs(true);
  render(<SplitPane />);
  fireEvent.keyDown(document.querySelector('[data-split-pane]')!, {key: 'Escape', ...how});
  expect(nav.closeSplit).not.toHaveBeenCalled();
});

it('leaves a text field on the first Escape and closes on the second', async () => {
  screenIs(true);
  body.value = <input aria-label="Name" defaultValue="Recipes" />;
  render(<SplitPane />);
  const field = document.querySelector<HTMLInputElement>('input')!;
  const pane = document.querySelector('[data-split-pane]')!;
  field.focus();
  escape(field);
  await waitFor(() => expect(document.activeElement).toBe(pane));
  expect(nav.closeSplit).not.toHaveBeenCalled();
  expect(field.value).toBe('Recipes');
  escape(pane);
  expect(nav.closeSplit).toHaveBeenCalledTimes(1);
});

it('keeps focus when the window widens past the point where it covers the page', () => {
  screenIs(true);
  const {rerender} = render(<SplitPane />);
  const pane = document.querySelector<HTMLElement>('[data-split-pane]')!;
  expect(document.activeElement).toBe(pane);
  screenIs(false);
  rerender(<SplitPane />);
  expect(document.activeElement).toBe(pane);
  expect(pane.tabIndex).toBe(-1);
});

it('gives focus back when the panel put it in a field of its own', () => {
  screenIs(true);
  nav.splitOpen = false;
  body.value = <input autoFocus />;
  const {rerender} = render(<><button id="open">Open</button><SplitPane /></>);
  document.getElementById('open')!.focus();
  nav.splitOpen = true;
  rerender(<><button id="open">Open</button><SplitPane /></>);
  expect(document.activeElement?.tagName).toBe('INPUT');
  nav.splitOpen = false;
  rerender(<><button id="open">Open</button><SplitPane /></>);
  expect(document.activeElement).toBe(document.getElementById('open'));
});

it('leaves an empty comment field on the first Escape and closes on the second', async () => {
  screenIs(true);
  body.value = <RichTextEditor value={[]} onChange={() => {}} ariaLabel="Comment" />;
  render(<SplitPane />);
  const field = document.querySelector<HTMLElement>('[contenteditable="true"]')!;
  const pane = document.querySelector('[data-split-pane]')!;
  field.tabIndex = 0; // jsdom doesn't focus editable text by itself.
  field.focus();
  escape(field);
  await waitFor(() => expect(document.activeElement).toBe(pane));
  escape(pane);
  expect(nav.closeSplit).toHaveBeenCalledTimes(1);
});
