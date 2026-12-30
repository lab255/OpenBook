import {afterEach, describe, expect, it} from 'vitest';
import {lastSelection} from '../selection';

const show = (html: string) => { document.body.innerHTML = html; };
const text = (id: string) => document.getElementById(id)!.firstChild!;
const select = (from: string, to = from) => {
  window.getSelection()!.setBaseAndExtent(text(from), 0, text(to), text(to).textContent!.length);
  document.dispatchEvent(new Event('selectionchange'));
};
afterEach(() => { document.body.innerHTML = ''; });

describe('the last selection', () => {
  const pages = '<div data-document-page="one"><p id="a">First words</p></div><div data-document-page="two"><p id="b">Second words</p></div>';

  it('belongs to the page it was made on', () => {
    show(pages);
    select('a');
    expect(lastSelection('one')).toBe('First words');
    expect(lastSelection('two')).toBe('');
    expect(lastSelection(undefined)).toBe('');
    select('b');
    expect(lastSelection('two')).toBe('Second words');
    expect(lastSelection('one')).toBe('');
  });

  it('stays when the focus moves on, and ignores what isn\'t the text of one page', () => {
    show(`${pages}<nav id="c">Sidebar</nav><div data-agent-panel><p id="d">An answer</p></div>`);
    select('a');
    window.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event('selectionchange'));
    select('c');
    select('d');
    select('a', 'b');
    expect(lastSelection('one')).toBe('First words');
    expect(lastSelection('two')).toBe('');
  });
});
