import * as Y from 'yjs';
import {afterEach, expect, it, vi} from 'vitest';

// Browsers have no crypto.randomUUID at plain http addresses. Ids then came from a
// counter that started again on every visit, so a new block could get the id of an
// old one, and deleting the new block removed the old one's text.
const {crypto} = globalThis;
// From source, because the built SDK would stay loaded between visits, and its
// counter with it. Paths in variables stay out of this package's type check.
const sdkSource = new URL('../../../../sdk/src/index.ts', import.meta.url).pathname;
const installer = new URL('../../../../sdk/src/installRandomUUID.ts', import.meta.url).pathname;
const loadSdk = (): Promise<typeof import('@book.dev/sdk')> => import(/* @vite-ignore */ sdkSource);

/** Load the app afresh, as opening the page does: the installer first, like `_app.tsx`. */
async function visit() {
  vi.resetModules();
  vi.stubGlobal('crypto', {getRandomValues: crypto.getRandomValues.bind(crypto)});
  vi.doMock('@book.dev/sdk', loadSdk);
  await import(/* @vite-ignore */ installer);
  return {model: await import('../model'), sdk: await loadSdk()};
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('@book.dev/sdk');
});

it('gives blocks written in two visits different ids, and deletes only the right one', async () => {
  const first = await visit();
  const before = first.model.createDoc([{type: 'paragraph', text: 'From the first visit'}]);
  const old = first.model.blockId(first.model.rootBlocks(before).get(0));

  const second = await visit();
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(before));
  const added = second.model.insertBlock(doc, second.model.rootBlocks(doc), 1, {type: 'paragraph', text: 'From the second visit'});
  expect(added).not.toBe(old);
  second.model.removeBlock(doc, added);
  const texts = second.model.rootBlocks(doc).map((block) => String(block.get('text')));
  expect(texts).toContain('From the first visit');
  expect(texts).not.toContain('From the second visit');
});

it('gives database properties made in two visits different ids', async () => {
  const ids = async () => (await visit()).sdk.defaultDatabaseSchema().properties.map((property) => property.id);
  const all = [...await ids(), ...await ids()];
  expect(new Set(all).size).toBe(all.length);
});
