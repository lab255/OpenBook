import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

/**
 * The fill means "Enter does this", so it has to sit on the first row once every
 * result is in. "table" and "map" match commands only through hidden keywords;
 * those used to appear first, hold the selection, and run on Enter while the
 * matching notes landed above them.
 */
const ran = vi.hoisted(() => ({page: vi.fn(), database: vi.fn(), template: vi.fn(), note: vi.fn(), create: vi.fn()}));
const search = vi.hoisted((): {settle: (notes: unknown[]) => void} => ({settle: () => {}}));
const icon = () => null;

vi.mock('@/data', () => ({
  useData: () => client,
}));
const client = {
  aiSearch: () => new Promise((resolve) => { search.settle = (results) => resolve({results}); }),
};
const navigation = {
  pages: [{id: 'p1', name: 'Reading room', parentId: null}],
  currentPageId: null,
  selectPage: ran.note,
  selectPageAtBlock: ran.note,
  searchRows: async () => [],
  setPageHint: () => {},
  createPage: ran.create,
};
const hud = {hud: {commandPalette: {open: true}}, setHud: () => {}};
vi.mock('@/providers', async () => {
  const {t} = await import('@/i18n');
  return {useHud: () => hud, useNavigation: () => navigation, useTranslation: () => ({t})};
});
vi.mock('@/components/useAppCommands', () => ({
  useAppCommands: () => [
    {id: 'new-page', group: 'create', title: 'New page', icon, run: ran.page, shortcut: {key: 'n', mod: true}},
    {id: 'favorite', group: 'view', title: 'Add to favorites', keywords: 'pin star unpin', icon, run: ran.page},
    {id: 'new-database', group: 'create', title: 'New database', keywords: 'table grid', icon, run: ran.database},
    {id: 'new-template', group: 'create', title: 'New from template', keywords: 'roadmap map', icon, run: ran.template},
  ],
}));

import {CommandMenu} from '../CommandMenu';

const input = () => screen.getByRole('combobox');
const rows = () => screen.queryAllByRole('option');
const lit = () => rows().findIndex((row) => row.getAttribute('aria-selected') === 'true');
const pointerAt = (target: Element, screenX: number) =>
  fireEvent(target, new MouseEvent('pointermove', {bubbles: true, screenX}));
const movePointer = (row: Element) => {
  pointerAt(document.body, 1);
  pointerAt(row, 5);
};
const type = async (value: string) => {
  fireEvent.change(input(), {target: {value}});
  await act(() => vi.advanceTimersByTimeAsync(200));
};
const land = async (...titles: string[]) => {
  await act(async () => {
    search.settle(titles.map((title) => ({pageId: `page of ${title}`, blockId: 'b', title, snippet: `${title} snippet`})));
    await vi.advanceTimersByTimeAsync(20);
  });
};

describe('CommandMenu search selection', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    Element.prototype.scrollIntoView = () => {};
    render(<CommandMenu />);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it.each([['table', 'database'], ['map', 'template']] as const)('lights the first note for "%s", not the command below it', async (query, command) => {
    await type(query);
    expect(rows(), 'a keyword-only command waits for the notes').toHaveLength(0);
    fireEvent.keyDown(input(), {key: 'Enter'});
    expect(ran[command]).not.toHaveBeenCalled();

    await land('Autumn budget', 'Field notes');
    expect(rows().map((row) => row.textContent)).toHaveLength(3);
    expect(lit()).toBe(0);
    fireEvent.keyDown(input(), {key: 'Enter'});
    expect(ran.note).toHaveBeenCalledWith('page of Autumn budget', 'b');
    expect(ran[command]).not.toHaveBeenCalled();
  });

  it('moves back to the first row when results land above the lit one', async () => {
    await type('table');
    await land('Table plan');
    await type('table p');
    await land('Seating table p', 'Table plan');
    expect(rows()[0].textContent).toContain('Seating table p');
    expect(lit()).toBe(0);
  });

  it('lights no row left over from the previous search, and Enter leaves it alone', async () => {
    await type('table');
    await land('Table plan');
    expect(lit()).toBe(0);
    await type('table p');
    expect(rows(), 'the old match stays in view').toHaveLength(1);
    expect(lit()).toBe(-1);
    fireEvent.keyDown(input(), {key: 'Enter'});
    expect(ran.note).not.toHaveBeenCalled();

    await land('Seating table p', 'Table plan');
    expect(lit()).toBe(0);
    fireEvent.keyDown(input(), {key: 'Enter'});
    expect(ran.note).toHaveBeenCalledExactlyOnceWith('page of Seating table p', 'b');
  });

  it('draws no fill while no row is lit, and says what it is waiting for', async () => {
    const filled = () => document.querySelector<HTMLElement>('[data-fluid-hover="command"]')!.style.opacity;
    const status = screen.getByRole('status');
    await type('table');
    await land('Seating table p', 'Table plan');
    expect(filled()).toBe('1');
    expect(status.textContent).toBe('');
    await type('table p');
    expect(lit()).toBe(-1);
    expect(filled()).toBe('0');
    expect(status.textContent, 'the same element throughout').toBe('Searching…');
    await land('Seating table p', 'Table plan');
    expect(lit()).toBe(0);
    expect(filled()).toBe('1');
    expect(status.textContent).toBe('');
  });

  it('lets the person pick a leftover row out by hand', async () => {
    await type('table');
    await land('Seating table p', 'Table plan');
    await type('table p');
    movePointer(rows()[1]);
    expect(lit()).toBe(1);
    await land('Seating table p', 'Table plan');
    expect(lit(), 'their choice survives the answer').toBe(1);
  });

  it('runs a title match at once, without waiting for the notes', async () => {
    fireEvent.change(input(), {target: {value: 'new p'}});
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(lit()).toBe(0);
    fireEvent.keyDown(input(), {key: 'Enter'});
    expect(ran.page).toHaveBeenCalledOnce();
  });

  it('runs a keyword match when nothing in the notes answers', async () => {
    await type('table');
    await land();
    fireEvent.keyDown(input(), {key: 'Enter'});
    expect(ran.database).toHaveBeenCalledOnce();
  });

  describe('when nothing matches', () => {
    const enter = () => fireEvent.keyDown(input(), {key: 'Enter'});
    const offer = async () => { await type('zzqx'); await land(); };
    const expectUnlit = () => {
      expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining('New page “zzqx”')]);
      expect(lit()).toBe(-1);
      expect(input().getAttribute('aria-activedescendant')).toBeNull();
      enter();
      expect(ran.create).not.toHaveBeenCalled();
    };

    it('offers a new page without lighting it, and Enter alone does nothing', async () => {
      await offer();
      expectUnlit();
      expect(document.querySelector<HTMLElement>('[data-fluid-hover="command"]')!.style.opacity).toBe('0');
    });

    it('creates the page once an arrow key has lit the row', async () => {
      await offer();
      fireEvent.keyDown(input(), {key: 'ArrowDown'});
      expect(lit()).toBe(0);
      enter();
      expect(ran.create).toHaveBeenCalledExactlyOnceWith('zzqx');
    });

    it('creates the page once one pointer move has lit the row', async () => {
      await offer();
      movePointer(rows()[0]);
      expect(lit()).toBe(0);
      enter();
      expect(ran.create).toHaveBeenCalledExactlyOnceWith('zzqx');
    });

    it('creates the page on a tap', async () => {
      await offer();
      fireEvent.pointerDown(rows()[0]);
      fireEvent.pointerUp(rows()[0]);
      expect(ran.create).toHaveBeenCalledExactlyOnceWith('zzqx');
    });

    it('stays unlit when the row arrives under a resting pointer', async () => {
      await offer();
      pointerAt(document.body, 5);
      pointerAt(rows()[0], 5);
      expectUnlit();
    });

    it('ignores an arrow pressed before the empty answer arrived', async () => {
      await type('zzqx');
      enter();
      fireEvent.keyDown(input(), {key: 'ArrowDown'});
      await land();
      expectUnlit();
    });

    it('does not pass the choice of a leftover row on to the offer', async () => {
      await type('zzq');
      await land('A zzqx plan');
      await type('zzqx');
      fireEvent.keyDown(input(), {key: 'ArrowDown'});
      expect(lit()).toBe(0);
      await land();
      expectUnlit();
    });

    it('goes unlit again when the words change', async () => {
      await offer();
      fireEvent.keyDown(input(), {key: 'ArrowDown'});
      await type('zzq');
      await land();
      await offer();
      expectUnlit();
    });

    it('goes unlit again for a one-letter search, which has no answer to wait for', async () => {
      await type('q');
      fireEvent.keyDown(input(), {key: 'ArrowDown'});
      expect(lit()).toBe(0);
      await type('z');
      expect(rows()).toHaveLength(1);
      expect(lit()).toBe(-1);
      enter();
      expect(ran.create).not.toHaveBeenCalled();
    });
  });

  it.each([['np', false], ['pin', true], ['unp', true], ['fav pin', true], ['fav npin', false]])('matches hidden keywords from the start of a word: "%s"', async (query, finds) => {
    await type(query);
    await land();
    expect(rows().some((row) => row.textContent?.includes('Add to favorites'))).toBe(finds);
  });

  it('still finds pages by title, without an error, where the text cannot be searched', async () => {
    vi.spyOn(client, 'aiSearch').mockRejectedValueOnce(new Error('View only.'));
    await type('reading');
    expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining('Reading room')]);
    expect(lit()).toBe(0);
    expect(document.body.textContent).not.toContain('View only.');
  });

  it('keeps key caps out of the accessible name and names the shortcut on the row', async () => {
    const row = screen.getByRole('option', {name: 'New page'});
    expect(row.getAttribute('aria-keyshortcuts')).toMatch(/^(Meta|Control)\+N$/);
    for (const option of rows()) {
      for (const cap of option.querySelectorAll('kbd')) expect(cap.closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });
});
