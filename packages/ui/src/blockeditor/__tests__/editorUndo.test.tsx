import {afterEach, describe, expect, it} from 'vitest';
import {useRef, type ReactNode} from 'react';
import {act, cleanup, fireEvent, render} from '@testing-library/react';
import {BlockEditor} from '../BlockEditor';
import {blockPlainText, createDoc, rootBlocks} from '../model';
import {writeSelection} from '../richtext';
import {usePaneFocus} from '@/components/usePaneFocus';

afterEach(cleanup);

type Side = 'page' | 'loading' | 'history';

/** The pane as SplitPane has it: it takes the focus by itself when it covers the page. */
function Pane({covering, children}: {covering: boolean; children: ReactNode}) {
  const paneRef = useRef<HTMLElement>(null);
  usePaneFocus({paneRef, splitOpen: true, covering, contents: 'b', closeSplit: () => {}});
  return <aside ref={paneRef} data-split-pane tabIndex={-1}>{children}</aside>;
}

/** A page with a side pane, each typed in where it has an editor, the pane last. */
function mount(first: {side?: Side; locked?: boolean; covering?: boolean} = {}) {
  const docs = [createDoc([{id: 'a', type: 'paragraph', text: 'One'}]), createDoc([{id: 'b', type: 'paragraph', text: 'Two'}])];
  const page = ({side = 'page', locked = false, covering = false}: typeof first) => (
    <>
      <main tabIndex={-1}><BlockEditor doc={docs[0]} readOnly={locked} /></main>
      <Pane covering={covering}>{side === 'page' ? <BlockEditor doc={docs[1]} /> : <button>{side}</button>}</Pane>
      <div role="dialog"><button>In a dialog</button></div>
      <input aria-label="Title" />
      <select><option>One</option></select>
    </>
  );
  const {container, rerender} = render(page({...first, covering: false}));
  const find = (selector: string) => container.querySelector(selector) as HTMLElement;
  const type = (id: string) => {
    const el = find(`[data-block-text="${id}"]`);
    act(() => { el.focus(); writeSelection(el, 3); });
    act(() => { el.dispatchEvent(new InputEvent('beforeinput', {inputType: 'insertText', data: '!', bubbles: true, cancelable: true})); });
  };
  type('a');
  if (!first.side) type('b');
  return {find, type, show: (next: typeof first) => rerender(page(next)), text: () => docs.map((doc) => blockPlainText(rootBlocks(doc).get(0)))};
}
const undo = (target: Element) => fireEvent.keyDown(target, {key: 'z', code: 'Slash', metaKey: true});

describe('undo without a caret', () => {
  it('works with a block selected, once per press, and so does redo', () => {
    const {find, text} = mount();
    fireEvent.keyDown(find('[data-block-text="b"]'), {key: 'Escape'});
    expect(document.activeElement).toBe(document.body);
    undo(document.body);
    expect(text()).toEqual(['One!', 'Two']);
    fireEvent.keyDown(document.body, {key: 'Z', code: 'Slash', metaKey: true, shiftKey: true});
    expect(text()).toEqual(['One!', 'Two!']);
  });

  it('goes to the pane in use', () => {
    const {find, text} = mount();
    act(() => find('main').focus());
    undo(find('main'));
    expect(text()).toEqual(['One', 'Two!']);
  });

  it('leaves text fields, dialogs and locked pages alone', () => {
    const {find, show, text} = mount();
    show({locked: true});
    undo(find('input'));
    undo(find('[role="dialog"] button'));
    act(() => find('main').focus());
    undo(find('main'));
    expect(text()).toEqual(['One!', 'Two!']);
  });

  it('works after choosing from a dropdown', () => {
    const {find, text} = mount();
    act(() => find('select').focus());
    undo(find('select'));
    expect(text()).toEqual(['One!', 'Two']);
  });

  it.each([false, true])('leaves the page alone while the pane loads, and after (pane covers the page: %s)', (covering) => {
    const {find, type, show, text} = mount({side: 'loading'});
    if (covering) act(() => (document.activeElement as HTMLElement).blur());
    show({side: 'loading', covering});
    if (!covering) act(() => find('aside').focus());
    expect(document.activeElement).toBe(find('aside'));
    undo(find('aside'));
    show({side: 'page', covering});
    undo(find('aside'));
    undo(document.body);
    expect(text()).toEqual(['One!', 'Two']);
    type('b');
    act(() => (document.activeElement as HTMLElement).blur());
    undo(document.body);
    expect(text()).toEqual(['One!', 'Two']);
  });

  it('keeps following the pane in use after one of the editors has closed', () => {
    const {find, show, text} = mount();
    show({side: 'history'});
    act(() => find('main').focus());
    act(() => find('main').blur());
    undo(document.body);
    expect(text()).toEqual(['One', 'Two!']);
    fireEvent.keyDown(document.body, {key: 'z', metaKey: true, shiftKey: true});
    fireEvent.pointerDown(find('aside button'));
    undo(document.body);
    expect(text()).toEqual(['One!', 'Two!']);
  });

  it('leaves the page alone from a pane without an editor', () => {
    const {find, text} = mount({side: 'history'});
    act(() => find('aside button').focus());
    undo(find('aside button'));
    fireEvent.pointerDown(find('aside'));
    undo(document.body);
    expect(text()).toEqual(['One!', 'Two']);
    act(() => find('main').focus());
    undo(document.body);
    expect(text()).toEqual(['One', 'Two']);
  });
});
