import {afterEach, expect, test} from 'vitest';
import {act, cleanup, render} from '@testing-library/react';
import {BlockEditor} from '../BlockEditor';
import {createDoc, docToJSON, rootBlocks, type NewBlock} from '../model';
import {writeSelection} from '../richtext';
afterEach(cleanup);
test.each(['togglelist', 'table'] as const)('Q2 %s paste mints fresh identities at every level in raw storage', type => {
  const copied: NewBlock = type === 'togglelist'
    ? {id: 't', type, text: 'container', children: [{id: 'child', type: 'paragraph', text: 'content'}]}
    : {id: 't', type, children: [{id: 'row', type: 'row', children: [{id: 'child', type: 'cell', text: 'content'}]}]};
  const doc = createDoc([copied, {id: 'host', type: 'paragraph', text: 'host'}]);
  const {container} = render(<BlockEditor doc={doc} />);
  const host = container.querySelector<HTMLElement>('[data-block-text="host"]')!;
  act(() => {host.focus(); writeSelection(host, 1);});
  act(() => {
    const event = new InputEvent('beforeinput', {inputType: 'insertFromPaste', bubbles: true, cancelable: true});
    Object.defineProperty(event, 'dataTransfer', {value: {getData: (type: string) => type === 'application/x-obe-blocks' ? JSON.stringify({v: 1, blocks: [copied]}) : ''}});
    host.dispatchEvent(event);
  });
  const raw = rootBlocks(doc).toJSON().filter((b: {type: string}) => b.type === type);
  expect(raw).toHaveLength(2);
  expect(raw[0].children[0].id).not.toBe(raw[1].children[0].id);
  if (type === 'table') expect(raw[0].children[0].children[0].id).not.toBe(raw[1].children[0].children[0].id);
  expect(docToJSON(doc)).toHaveLength(3);
  doc.destroy();
});
