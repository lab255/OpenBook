import {describe, it, expect, afterEach, beforeEach, vi} from 'vitest';
import {act, render, screen, cleanup, fireEvent} from '@testing-library/react';
import {BlockEditor} from '../BlockEditor';
import {LinkPicker} from '../LinkPicker';
import {createDoc} from '../model';
import {readSelection, writeSelection} from '../richtext';
import {setPageLinkBridge, type PageLinkResult} from '@/lib/pageLinks';

const PAGES: Array<PageLinkResult & {db: boolean}> = [
  {id: 'p1', label: 'Roadmap', icon: '📄', db: false},
  {id: 'p2', label: 'Tasks', icon: '🗃', db: true},
  {id: 'p3', label: 'Notes', icon: '📄', db: false},
];

beforeEach(() => {
  setPageLinkBridge({
    createSubpage: async () => 'x',
    openPage: () => {},
    label: (id) => PAGES.find((p) => p.id === id)?.label ?? 'Untitled',
    icon: () => '📄',
    createPage: async () => 'x',
    searchPages: (query, opts) =>
      PAGES.filter((p) => (!opts?.databasesOnly || p.db) && p.label.toLowerCase().includes(query.toLowerCase())).map(
        ({id, label, icon}) => ({id, label, icon}),
      ),
  });
});
afterEach(() => {
  cleanup();
  setPageLinkBridge(null);
  vi.restoreAllMocks();
});

describe('LinkPicker', () => {
  it('lists all pages and picks one', () => {
    const onPick = vi.fn();
    render(<LinkPicker kind="page" anchorEl={null} onPick={onPick} onClose={() => {}} />);
    expect(screen.getByText('Roadmap')).toBeTruthy();
    expect(screen.getByText('Tasks')).toBeTruthy();
    fireEvent.mouseDown(screen.getByText('Roadmap'));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({id: 'p1', label: 'Roadmap'}));
  });

  it('restricts to databases when kind is database', () => {
    render(<LinkPicker kind="database" anchorEl={null} onPick={() => {}} onClose={() => {}} />);
    expect(screen.getByText('Tasks')).toBeTruthy(); // the only database
    expect(screen.queryByText('Roadmap')).toBeNull();
    expect(screen.queryByText('Notes')).toBeNull();
  });

  it('filters by the search query', () => {
    render(<LinkPicker kind="page" anchorEl={null} onPick={() => {}} onClose={() => {}} />);
    fireEvent.change(screen.getByRole('combobox'), {target: {value: 'note'}});
    expect(screen.getByText('Notes')).toBeTruthy();
    expect(screen.queryByText('Roadmap')).toBeNull();
  });

  it('preserves arrow-key navigation and Enter selection', () => {
    const onPick = vi.fn();
    render(<LinkPicker kind="page" anchorEl={null} onPick={onPick} onClose={() => {}} />);
    const input = screen.getByRole('combobox');
    const options = screen.getAllByRole('option');

    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
    expect(options[0].getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(input, {key: 'ArrowDown'});
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1].id);
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, {key: 'ArrowUp'});
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0].id);
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(input, {key: 'ArrowDown'});
    fireEvent.keyDown(input, {key: 'Enter'});

    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({id: 'p2', label: 'Tasks'}));
  });

  it('measures its rendered size, flips above, clamps, and repositions on resize', () => {
    let viewportWidth = 1000;
    vi.spyOn(window, 'innerWidth', 'get').mockImplementation(() => viewportWidth);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(288);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    const anchor = document.createElement('div');
    vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
      left: 900,
      right: 940,
      top: 680,
      bottom: 700,
      width: 40,
      height: 20,
      x: 900,
      y: 680,
      toJSON: () => ({}),
    });

    render(<LinkPicker kind="page" anchorEl={anchor} onPick={() => {}} onClose={() => {}} />);
    const picker = screen.getByRole('dialog');
    expect(picker.style.left).toBe('704px');
    expect(picker.style.top).toBe('374px');
    expect(picker.style.maxHeight).toBe('300px');

    viewportWidth = 600;
    fireEvent.resize(window);
    expect(picker.style.left).toBe('304px');
  });

  it('scrolls a fully off-viewport anchor into view before measuring', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1000);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(720);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(288);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    const anchor = document.createElement('div');
    let offscreen = true;
    anchor.scrollIntoView = vi.fn(() => {
      offscreen = false;
    });
    vi.spyOn(anchor, 'getBoundingClientRect').mockImplementation(() =>
      offscreen ? new DOMRect(100, -100, 40, 20) : new DOMRect(100, 300, 40, 20),
    );

    render(<LinkPicker kind="page" anchorEl={anchor} onPick={() => {}} onClose={() => {}} />);

    expect(anchor.scrollIntoView).toHaveBeenCalledWith({block: 'center'});
    const picker = screen.getByRole('dialog');
    expect(picker.style.left).toBe('100px');
    expect(picker.style.top).toBe('326px');
  });

  it('remeasures unconstrained when filtered results expand again', () => {
    let naturalHeight = 300;
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute('role') !== 'dialog') return 0;
      return this.style.maxHeight ? Number.parseFloat(this.style.maxHeight) : naturalHeight;
    });
    render(<LinkPicker kind="page" anchorEl={null} onPick={() => {}} onClose={() => {}} />);
    const picker = screen.getByRole('dialog');

    naturalHeight = 100;
    fireEvent.change(screen.getByRole('combobox'), {target: {value: 'note'}});
    expect(picker.style.maxHeight).toBe('120px');

    naturalHeight = 300;
    fireEvent.change(screen.getByRole('combobox'), {target: {value: ''}});
    expect(picker.style.maxHeight).toBe('300px');
  });

  it('uses menu-family surface, row, and state styles', () => {
    render(<LinkPicker kind="page" anchorEl={null} onPick={() => {}} onClose={() => {}} />);
    const picker = screen.getByRole('dialog');
    const active = screen.getByRole('option', {name: /Roadmap/});

    expect(picker.dataset.state).toBe('open');
    expect(picker.className).toContain('rounded-md');
    expect(picker.className).toContain('p-1');
    expect(picker.className).toContain('shadow-overlay');
    expect(picker.className).toContain('data-[state=open]:fade-in-0');
    expect(picker.className).toContain('data-[state=open]:zoom-in-95');
    expect(active.className.split(/\s+/)).toContain('bg-hover');
    expect(screen.getByRole('option', {name: /Tasks/}).className.split(/\s+/)).not.toContain('bg-hover');
    expect(active.className).not.toContain('bg-accent');
  });

  it('follows its command block until it scrolls outside the editor pane', () => {
    const pane = document.createElement('div');
    const anchor = pane.appendChild(document.createElement('div'));
    vi.spyOn(pane, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 800, 600));
    const rect = vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 200, 40, 20));
    const onClose = vi.fn();
    const {container} = render(<LinkPicker kind="page" anchorEl={anchor} onPick={() => {}} onClose={onClose} />);
    container.appendChild(pane);
    rect.mockReturnValue(new DOMRect(100, 140, 40, 20));
    rect.mockClear();
    fireEvent.scroll(pane);
    expect(rect).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').style.top).toBe('166px');
    rect.mockReturnValue(new DOMRect(100, 50, 40, 20));
    fireEvent.scroll(pane);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on outside click, Escape, and outside scroll but not list scroll', () => {
    const onClose = vi.fn();
    render(<LinkPicker kind="page" anchorEl={null} onPick={() => {}} onClose={onClose} />);

    fireEvent.scroll(screen.getByRole('listbox'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.scroll(window);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(screen.getByRole('combobox'), {key: 'Escape'});
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(document.body);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

it('gives the cursor back to the text on Escape, where the command was typed', () => {
  Element.prototype.scrollIntoView ??= () => {};
  const doc = createDoc([{id: 'a', type: 'paragraph', text: 'One two'}]);
  const {container} = render(<BlockEditor doc={doc} />);
  const text = container.querySelector<HTMLElement>('[data-block-text="a"]')!;
  act(() => text.focus());
  writeSelection(text, 4);
  for (const data of '/link') fireEvent(text, new InputEvent('beforeinput', {inputType: 'insertText', data, bubbles: true, cancelable: true}));
  fireEvent.mouseDown(screen.getByText('Link to page').closest('.obe-slash-item')!);
  const input = screen.getByRole('combobox', {hidden: true});
  act(() => input.focus());
  fireEvent.keyDown(input, {key: 'Escape'});
  expect(screen.queryByRole('combobox', {hidden: true})).toBeNull();
  expect(document.activeElement).toBe(text);
  expect(readSelection(text)).toEqual({start: 4, end: 4});
});
