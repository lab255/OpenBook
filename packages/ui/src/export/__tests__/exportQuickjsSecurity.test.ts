import {beforeAll, describe, expect, it, vi} from 'vitest';
import {createDoc, encodeSnapshot, type NewBlock} from '../../blockeditor/model';
import {calculationWarning, markMissingCalculations} from '../calculationMarkers';
import {toHtml} from '../toHtml';
import {projectSnapshotForExport} from '../../blockeditor/exportBlocks';
import {computeExportCells} from '../../blockeditor/kit/scope';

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

  it('finishes many runaway cells with visible markers and keeps the source', async () => {
    const blocks: NewBlock[] = Array.from({length: 24}, (_, index) => ({
      id: `runaway-${index}`,
      type: 'code',
      text: 'while (true) {}',
      props: {live: true, name: `runaway${index}`},
    }));
    const started = performance.now();
    const doc = createDoc(blocks);
    const cells = await computeExportCells(doc);
    const elapsedMs = performance.now() - started;

    expect(cells.size).toBe(blocks.length);
    expect([...cells.values()].every((cell) => cell.value === undefined)).toBe(true);
    expect(elapsedMs).toBeLessThan(450);
    const snapshot = markMissingCalculations(projectSnapshotForExport({
      editor: 'blocks' as const, blockdoc: encodeSnapshot(doc), values: [], names: [], editorjs: {blocks: []},
    }, undefined, cells));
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
