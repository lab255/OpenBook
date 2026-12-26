import '@/i18n/__tests__/loadCatalogs';
import {cleanup, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it} from 'vitest';
import {setLocale} from '@/i18n';
import {BlockEditor} from '../BlockEditor';
import {PrintingContext} from '@/lib/printing';
import {blockChildren, blockProp, createDoc, findBlock} from '../model';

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
});
