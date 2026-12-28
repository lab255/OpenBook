import {expect, test} from 'vitest';
import * as Y from 'yjs';
import {connectPageSaver} from '../saver';

test('only work done here counts as unsaved: not opening a page, not what a peer typed', async () => {
  const doc = new Y.Doc(); doc.getText('t').insert(0, 'old page');
  // null: a page from before binary storage, which this client still has to convert.
  const conn = connectPageSaver(doc, null, {canWrite: true, initialSnapshot: null, loadedSnapshot: Y.snapshot(doc), save() {}});
  try {
    expect(conn.hasUnsavedChanges()).toBe(true);
    expect(conn.hasUnsavedEdits()).toBe(false);
    const peer = new Y.Doc(); peer.getText('t').insert(0, 'peer ');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'net');
    expect(conn.hasUnsavedEdits()).toBe(false);
    doc.transact(() => doc.getText('t').insert(0, 'mine '), 'local');
    expect(conn.hasUnsavedEdits()).toBe(true);
    await conn.flush();
    expect(conn.hasUnsavedEdits()).toBe(false);
    doc.transact(() => doc.getText('t').delete(0, 5), 'local');
    expect(conn.hasUnsavedEdits()).toBe(true);
  } finally { conn.disconnect(); doc.destroy(); }
});
