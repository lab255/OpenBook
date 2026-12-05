import {expect, test} from 'vitest';
import {Window} from 'happy-dom';
import {bookHtmlToPage, pageToBookHtml, type BookPageRecord, type PageSnapshot} from '@book.dev/sdk';

const atoms = ['', '</script', '</script>', '<!--', '<!--<script', '<!--<script>', ']]>', '\u2028', '\ud800', '\u0000', 'x'.repeat(16384)];
function record(text: string, shape: number): BookPageRecord {
  const data: PageSnapshot = shape === 0
    ? {editorjs: {blocks: [{id: 'b', type: 'paragraph', data: {text}}]}, names: [], values: []}
    : {editorjs: {blocks: []}, names: [], values: [], editor: 'blocks', blockdoc: {blocks: [{id: 'b', type: 'paragraph', text: [{t: text}], children: [{id: 'c', type: 'code', text: [{t: text}]}]}]}};
  return {id: 'page', name: text, icon: shape ? null : text, updatedAt: '2026-01-01T00:00:00.000Z', data};
}

test('M5 bounded exhaustive: 11² hostile-string pairs × 2 shapes × 2 runtime modes', () => {
  let cases = 0;
  for (const a of atoms) for (const b of atoms) for (const shape of [0, 1]) for (const runtimeRef of [false, true]) {
    const p = record(a + b, shape);
    expect(bookHtmlToPage(pageToBookHtml(p, {runtimeRef}))).toEqual(p);
    cases++;
  }
  expect(cases).toBe(484);
});

test('M5 mutation: unescape closing script tag breaks lossless reader', () => {
  const p = record('</script>', 0);
  const broken = pageToBookHtml(p).split('<\\/').join('</');
  expect(bookHtmlToPage(broken)).not.toEqual(p);
});

test('M5 DOM parser checks island boundary and trailing sentinel', () => {
  const window = new Window();
  try {
    for (const text of atoms) {
      const p = record(text, 0);
      window.document.write(pageToBookHtml(p).replace('</body>', '<p id="sentinel">after</p></body>'));
      const island = window.document.querySelector('script[type="application/openbook+json"]');
      expect(island).not.toBeNull();
      expect(JSON.parse(island!.textContent!)).toEqual({version: 1, ...p});
      expect(window.document.querySelector('#sentinel')?.textContent).toBe('after');
      window.document.open();
    }
  } finally {void window.happyDOM.close();}
});
