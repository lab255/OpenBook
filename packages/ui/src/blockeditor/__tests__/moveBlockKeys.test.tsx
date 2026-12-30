import {afterEach, expect, it} from 'vitest';
import {cleanup, fireEvent, render} from '@testing-library/react';
import {BlockEditor} from '../BlockEditor';
import {blockId, createDoc, moveBlockBy, rootBlocks} from '../model';

afterEach(cleanup);

const seed = () => createDoc(['a', 'b', 'c'].map((id) => ({id, type: 'paragraph' as const, text: id})));

it('moves the selected block with the keys, one place at a time, and stops at the ends', () => {
  const doc = seed();
  const {container} = render(<BlockEditor doc={doc} />);
  const order = () => rootBlocks(doc).toArray().map(blockId).join('');
  const move = (key: string) => fireEvent.keyDown(document.body, {key, metaKey: true, shiftKey: true});
  fireEvent.keyDown(container.querySelector('[data-block-text="a"]')!, {key: 'Escape'});
  move('ArrowDown');
  expect(order()).toBe('bac');
  move('ArrowDown');
  expect(order()).toBe('bca');
  move('ArrowDown');
  expect(order()).toBe('bca');
  move('ArrowUp');
  expect(order()).toBe('bac');
});

it('moves a block inside a toggle without taking it out', () => {
  const doc = createDoc([{id: 't', type: 'togglelist', text: 't', children: ['x', 'y'].map((id) => ({id, type: 'paragraph' as const, text: id}))}]);
  const children = () => (rootBlocks(doc).toJSON()[0].children as {id: string}[]).map((block) => block.id);
  moveBlockBy(doc, 'x', 1);
  expect(children()).toEqual(['y', 'x']);
  moveBlockBy(doc, 'x', 1);
  expect(children()).toEqual(['y', 'x']);
});
