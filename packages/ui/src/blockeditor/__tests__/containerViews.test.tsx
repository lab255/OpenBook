import '@/i18n/__tests__/loadCatalogs';
import {act, cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {setLocale} from '@/i18n';
import {BlockEditor} from '../BlockEditor';
import {registerCustomBlock} from '../registry';
import {registerBlockEditorDoc} from '@/lib/aiBridge';
import {setAssetBridge} from '@/lib/assetBridge';
import {PrintingContext} from '@/lib/printing';
import {blockChildren, blockProp, createDoc, findBlock, insertBlock, rootBlocks} from '../model';

afterEach(() => { cleanup(); setLocale('en'); });

describe('container presentation', () => {
  it.each([
    ['en', 'Item 1', 'Add item', 'Item label'],
    ['de', 'Element 1', 'Element hinzufügen', 'Elementbeschriftung'],
    ['ja', '項目 1', '項目を追加', '項目のラベル'],
    ['zh', '项目 1', '添加项目', '项目标签'],
  ] as const)('names new accordion items in %s', (locale, label, add, aria) => {
    setLocale(locale);
    const doc = createDoc([{id: 'acc', type: 'accordion', children: []}]);
    render(<BlockEditor doc={doc} />);
    fireEvent.click(screen.getByRole('button', {name: add}));
    const item = blockChildren(findBlock(doc, 'acc')!.block)!.get(0);
    expect(blockProp(item, 'label')).toBe(label);
    expect((screen.getByRole('textbox', {name: aria}) as HTMLInputElement).value).toBe(label);
  });

  it('keeps the same chevron when an item collapses and leaves its body navigable', () => {
    const doc = createDoc([{id: 'acc', type: 'accordion', children: [
      {id: 'item', type: 'accordionsection', props: {label: 'Existing section'}, children: [{type: 'paragraph', text: [{t: 'Body'}]}]},
    ]}]);
    const {container} = render(<BlockEditor doc={doc} />);
    const toggle = container.querySelector('.obe-acc-toggle')!;
    const chevron = toggle.querySelector('svg');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.obe-acc-body')).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.querySelector('svg')).toBe(chevron);
    expect(container.querySelector('.obe-acc-body')).toBeNull();
    fireEvent.click(toggle);
    expect(container.querySelector('.obe-acc-body')).toBeTruthy();
    expect(blockProp(findBlock(doc, 'item')!.block, 'label')).toBe('Existing section');
  });

  it('opens toggles, sections and tabs on paper, and leaves the page as it was', () => {
    const body = (t: string) => [{type: 'paragraph' as const, text: [{t}]}];
    const doc = createDoc([
      {type: 'togglelist', props: {collapsed: true}, text: [{t: 'Toggle'}], children: body('In toggle')},
      {type: 'accordion', children: [{type: 'accordionsection', props: {label: 'Section', collapsed: true}, children: body('In section')}]},
      {type: 'tabs', props: {active: 1}, children: ['One', 'Two', 'Three'].map((label) => ({type: 'tab' as const, props: {label}, children: body(`In ${label}`)}))},
      {type: 'tabs', props: {gated: true}, children: [
        {type: 'tab', props: {label: 'First'}, children: [{type: 'todo', text: [{t: 'To do'}]}]},
        {type: 'tab', props: {label: 'Locked'}, children: body('In locked')},
      ]},
    ]);
    let edits = 0;
    doc.on('update', () => { edits += 1; });
    const page = (printing: boolean) => <PrintingContext.Provider value={printing}><BlockEditor doc={doc} /></PrintingContext.Provider>;
    const {container, rerender} = render(page(false));
    const before = container.textContent;
    const shown = container.querySelector('.obe-cnt-panel');
    expect(before).not.toMatch(/In (toggle|section|One|Three)/);
    rerender(page(true));
    expect(container.textContent).toMatch(/In toggle.*In section.*OneIn One.*TwoIn Two.*ThreeIn Three.*Locked/);
    expect(container.textContent).not.toContain('In locked');
    expect(container.querySelector('.obe-cnt-panel')).toBe(shown);
    rerender(page(false));
    expect(container.textContent).toBe(before);
    expect(edits).toBe(0);
  });

  it('mounts only plain blocks to print, so nothing is uploaded, loaded or changed', async () => {
    const putAsset = vi.fn(async () => ({id: 'uploaded'}));
    const getAsset = vi.fn(async () => null);
    const database = vi.fn(() => <p>Rows</p>);
    const plugin = vi.fn(() => <p>Plugin</p>);
    setAssetBridge({putAsset, getAsset});
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    const doc = createDoc([{id: 'toggle', type: 'togglelist', props: {collapsed: true}, text: [{t: 'Toggle'}], children: [
      {type: 'paragraph', text: [{t: 'Plain text'}]},
      {type: 'image', props: {src}},
      {type: 'image', props: {src: 'https://example.com/a.png', alt: 'Remote picture'}},
      {type: 'image', props: {assetId: 'stored'}},
      {type: 'htmlArtifact', props: {assetId: 'page', title: 'Artifact'}},
      {type: 'code', props: {live: true, name: 'x'}, text: [{t: '1 + 1'}]},
      {type: 'group', props: {sync: 'shared'}, children: []},
      {type: 'dbview', props: {pageId: 'db'}},
      {type: 'some/plugin'},
    ]}]);
    const undo = [registerBlockEditorDoc('page', doc), registerCustomBlock({type: 'dbview', render: database}), registerCustomBlock({type: 'some/plugin', render: plugin}), () => setAssetBridge(null)];
    try {
      let edits = 0;
      doc.on('update', () => { edits += 1; });
      const page = (printing: boolean) => <PrintingContext.Provider value={printing}><BlockEditor doc={doc} /></PrintingContext.Provider>;
      const {container, rerender} = render(page(false));
      rerender(page(true));
      await new Promise((done) => setTimeout(done, 20));
      expect(container.textContent).toContain('Plain text');
      expect([...container.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([src]);
      expect(container.querySelector('iframe')).toBeNull();
      expect(container.querySelectorAll('.ob-print-note')).toHaveLength(7);
      rerender(page(false));
      for (const call of [putAsset, getAsset, database, plugin]) expect(call).not.toHaveBeenCalled();
      expect(edits).toBe(0);
      // Opened by hand, the same blocks do mount.
      fireEvent.click(container.querySelector('.obe-togglelist-marker')!);
      await vi.waitFor(() => expect(putAsset).toHaveBeenCalled());
      expect(database).toHaveBeenCalled();
    } finally {
      undo.forEach((off) => off());
    }
  });

  it('prints a block that arrived during an earlier print', () => {
    const doc = createDoc([{type: 'paragraph', text: [{t: 'Text'}]}]);
    const page = (printing: boolean) => <PrintingContext.Provider value={printing}><BlockEditor doc={doc} /></PrintingContext.Provider>;
    const {container, rerender} = render(page(true));
    act(() => insertBlock(doc, rootBlocks(doc), 1, {type: 'image', props: {src: 'https://example.com/a.png'}}));
    expect(container.querySelector('.ob-print-note')).toBeTruthy();
    rerender(page(false));
    const image = container.querySelector('img');
    expect(image).toBeTruthy();
    rerender(page(true));
    expect(container.querySelector('img')).toBe(image);
    expect(container.querySelector('.ob-print-note')).toBeNull();
  });
});
