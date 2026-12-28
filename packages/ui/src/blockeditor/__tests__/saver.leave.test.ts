import {expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {PageRevisionConflictError, type StoredPage} from '@book.dev/sdk';
import {connectPageSaver} from '../saver';

const text = (doc: Y.Doc) => doc.getText('t').toString();
const type = (doc: Y.Doc, word: string) => doc.transact(() => doc.getText('t').insert(doc.getText('t').length, word), 'local');
function open(stored: Y.Doc | null) {
  const doc = new Y.Doc();
  if (stored) Y.applyUpdate(doc, Y.encodeStateAsUpdate(stored));
  else doc.getText('t').insert(0, 'new ');
  const save = vi.fn(async () => {}), sendMissing = vi.fn<(update: string) => void>();
  const saver = connectPageSaver(doc, null, {
    canWrite: true, initialSnapshot: stored ? Y.encodeStateAsUpdate(stored) : undefined, loadedSnapshot: Y.snapshot(doc), save, sendMissing,
  });
  return {doc, saver, save, sendMissing};
}

test('leaving sends only what is missing, next to what others saved meanwhile', () => {
  const server = new Y.Doc(); server.getText('t').insert(0, 'x'.repeat(100_000));
  const {doc, saver, save, sendMissing} = open(server);
  try {
    saver.leave();
    expect(sendMissing).not.toHaveBeenCalled(); // Only read.
    type(doc, 'mine');
    server.getText('t').insert(0, 'theirs ');
    saver.leave();
    const update = sendMissing.mock.calls[0][0];
    expect(update.length).toBeLessThan(200);
    Y.applyUpdate(server, Uint8Array.from(atob(update), c => c.charCodeAt(0)));
    expect(text(server)).toMatch(/^theirs x+mine$/);
    expect(save).not.toHaveBeenCalled();
    // The person has to decide about a conflict. Leaving doesn't do it for them.
    saver.suspendConflict(new PageRevisionConflictError({id: 'p', data: {}} as StoredPage, 'foreign-history'));
    saver.leave();
    expect(sendMissing).toHaveBeenCalledTimes(1);
  } finally { saver.disconnect(); doc.destroy(); }
});

test('a page the server has no history of is saved whole, and after that only its changes', async () => {
  const {doc, saver, save, sendMissing} = open(null);
  try {
    type(doc, 'words');
    saver.leave();
    await vi.waitFor(() => expect(saver.hasUnsavedEdits()).toBe(false));
    expect(save).toHaveBeenCalledTimes(1);
    expect(sendMissing).not.toHaveBeenCalled();
    type(doc, 'more');
    saver.leave();
    expect(sendMissing).toHaveBeenCalledTimes(1);
  } finally { saver.disconnect(); doc.destroy(); }
});
