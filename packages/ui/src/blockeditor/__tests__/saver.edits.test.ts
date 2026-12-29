import {expect, test, vi} from 'vitest';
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

test('what the same person typed in another tab is unsaved here too, until it is saved', async () => {
  const doc = new Y.Doc(); doc.getText('t').insert(0, 'page');
  const save = vi.fn();
  const conn = connectPageSaver(doc, null, {canWrite: true, initialSnapshot: Y.encodeStateAsUpdate(doc), save});
  try {
    const tab = new Y.Doc(); Y.applyUpdate(tab, Y.encodeStateAsUpdate(doc));
    tab.getText('t').insert(0, 'typed there ');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(tab), 'bc-remote');
    expect(conn.hasUnsavedEdits()).toBe(true);
    expect(conn.hasUnsavedOwnChanges()).toBe(false); // the other tab saves it
    conn.observeServerSnapshot(Y.encodeStateAsUpdate(tab));
    expect(conn.hasUnsavedEdits()).toBe(false);
    tab.getText('t').delete(0, 6);
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(tab), 'bc-remote');
    expect(conn.hasUnsavedEdits()).toBe(true);
    conn.observeServerSnapshot(Y.encodeStateAsUpdate(tab));
    expect(conn.hasUnsavedEdits()).toBe(false);
  } finally { conn.disconnect(); doc.destroy(); }
  expect(save).not.toHaveBeenCalled();
});
