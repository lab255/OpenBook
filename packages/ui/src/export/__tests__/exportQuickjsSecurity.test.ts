import {beforeAll, describe, expect, it, vi} from 'vitest';
import {createDoc, encodeSnapshot, type NewBlock} from '../../blockeditor/model';
import {calculationWarning, markMissingCalculations} from '../calculationMarkers';
import {toHtml} from '../toHtml';
import {projectSnapshotForExport} from '../../blockeditor/exportBlocks';
import {computeExportCells, computeSaveCells} from '../../blockeditor/kit/scope';

describe('authoritative QuickJS export boundary', () => {
  beforeAll(async () => {
    // Keep the aggregate-budget assertion about formula execution, not the
    // one-time lazy WASM load it intentionally follows.
    await computeExportCells(createDoc([{
      id: 'warm',
      type: 'formula',
      props: {source: '1 + 1'},
    }]));
  });

  it('does not carry globals leaked by one document into the next export', async () => {
    const first = createDoc([{
      id: 'first',
      type: 'code',
      text: 'try { leaked = 41; } catch (_) {} try { globalThis.leaked = 42; } catch (_) {} return 7;',
      props: {live: true, name: 'first'},
    }]);
    expect((await computeExportCells(first)).get('first')).toEqual({value: 7});

    const second = createDoc([{
      id: 'second',
      type: 'formula',
      props: {source: 'typeof leaked + "/" + typeof globalThis.leaked'},
    }]);
    expect((await computeExportCells(second)).get('second'))
      .toEqual({value: 'undefined/undefined'});
  });

  it('finishes a finite chain despite clock jumps between cells', async () => {
    const doc = createDoc([
      {id: 'best', type: 'code', text: 'Math.min(86, 99)', props: {live: true, name: 'best'}},
      {id: 'double', type: 'formula', props: {source: 'best * 2'}},
      {id: 'chart', type: 'kitchart', props: {source: '[best, best + 1]'}},
    ]);
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 101);
    try {
      const cells = await computeExportCells(doc);
      expect(cells.get('best')).toEqual({value: 86});
      expect(cells.get('double')).toEqual({value: 172});
      expect(cells.get('chart')).toEqual({value: [86, 87]});
    } finally {
      clock.mockRestore();
    }
  });

  it('preserves main’s output for errors, no return, empty formulas and independent successors (H1–H3)', async () => {
    const doc = createDoc([
      {id: 'a', type: 'formula', props: {source: '1 + 1'}},
      {id: 'b', type: 'formula', props: {source: 'missingName + 1'}},
      {id: 'c', type: 'formula', props: {source: '2 + 2'}},
      {id: 'd', type: 'code', text: 'return 5', props: {live: true, name: 'd'}},
      {id: 'e', type: 'code', text: 'const x = 1;', props: {live: true}},
      {id: 'f', type: 'formula', props: {source: '3 * 3'}},
      {id: 'g', type: 'formula', props: {source: ''}},
      {id: 'h', type: 'formula', props: {source: '4 * 4'}},
    ]);
    const raw = {editor: 'blocks' as const, blockdoc: encodeSnapshot(doc), values: [], names: [], editorjs: {blocks: []}};
    // Save uses main's original synchronous evaluator. Freeze the clock for this finite baseline.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      const baseline = projectSnapshotForExport(raw, undefined, await computeSaveCells(doc));
      const cells = await computeExportCells(doc);
      expect([...cells.values()].map((cell) => cell.value)).toEqual([2, undefined, 4, 5, undefined, 9, undefined, 16]);
      const snapshot = markMissingCalculations(projectSnapshotForExport(raw, undefined, cells), cells);
      expect(calculationWarning(snapshot, 'Shop')).toBeUndefined();
      expect(toHtml(snapshot, 'Shop', '')).toBe(toHtml(baseline, 'Shop', ''));
    } finally {
      clock.mockRestore();
    }
  });

  it('allows a finite calculation beyond the live 25 ms limit (H5)', async () => {
    const doc = createDoc([
      {id: 's', type: 'code', text: 'let s=0; for(let i=0;i<4e6;i++) s+=i; return s', props: {live: true, name: 's'}},
      {id: 'k', type: 'formula', props: {source: '5 * 5'}},
    ]);
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => Math.min(150, now++));
    try {
      const cells = await computeExportCells(doc);
      expect(now).toBeGreaterThan(100);
      expect(cells.get('s')).toEqual({value: 7999998000000});
      expect(cells.get('k')).toEqual({value: 25});
    } finally {
      clock.mockRestore();
    }
  });

  it('propagates a timeout only through actual reads, including fallback expressions', async () => {
    const doc = createDoc([
      {id: 'loop', type: 'code', text: 'while (true) {}', props: {live: true, name: 'loop'}},
      {id: 'dependent', type: 'formula', props: {source: 'loop ?? 42', name: 'derived'}},
      {id: 'independent', type: 'formula', props: {source: 'true ? 7 : loop'}},
      {id: 'light', type: 'statuslight', props: {source: 'scope.derived || true'}},
    ]);
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 501);
    try {
      const cells = await computeExportCells(doc);
      expect(cells.get('loop')?.stopped).toBe(true);
      expect(cells.get('dependent')?.stopped).toBe(true);
      expect(cells.get('independent')).toEqual({value: 7});
      expect(cells.get('light')?.stopped).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it('finishes many runaway cells with visible markers and keeps the source', async () => {
    const blocks: NewBlock[] = Array.from({length: 24}, (_, index) => ({
      id: `runaway-${index}`,
      type: 'code',
      text: 'while (true) {}',
      props: {live: true, name: `runaway${index}`},
    }));
    const started = performance.now();
    const doc = createDoc(blocks);
    // Exercise all 24 individual 500 ms stops without a real wait.
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now += 501);
    const cells = await computeExportCells(doc).finally(() => clock.mockRestore());
    const elapsedMs = performance.now() - started;

    expect(cells.size).toBe(blocks.length);
    expect([...cells.values()].every((cell) => cell.value === undefined)).toBe(true);
    expect(elapsedMs).toBeLessThan(450);
    const snapshot = markMissingCalculations(projectSnapshotForExport({
      editor: 'blocks' as const, blockdoc: encodeSnapshot(doc), values: [], names: [], editorjs: {blocks: []},
    }, undefined, cells), cells);
    expect(calculationWarning(snapshot, 'Shop')).toContain('Shop — runaway0');
    const html = toHtml(snapshot, 'Shop', '');
    expect(html.split('</main>')[0].match(/Not calculated/g)).toHaveLength(blocks.length);
    expect(html.split('</main>')[1]).toContain('while (true) {}');
  });

  it('never lets an export formula call the host Tauri bridge', async () => {
    const invoke = vi.fn();
    const host = globalThis as typeof globalThis & {
      __TAURI_INTERNALS__?: {invoke: typeof invoke};
    };
    host.__TAURI_INTERNALS__ = {invoke};
    try {
      const doc = createDoc([{
        id: 'attack',
        type: 'formula',
        props: {source: 'globalThis.__TAURI_INTERNALS__.invoke("api_request", {path: "/keychain"})'},
      }]);
      expect((await computeExportCells(doc)).get('attack')).toEqual({value: undefined});
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      delete host.__TAURI_INTERNALS__;
    }
  });
});
