import {revisionedCommit} from './revisionedCommit';
import {afterEach, expect, test, vi} from 'vitest';
import * as Y from 'yjs';
import {connectPageSaver} from '../saver';
import {harness, sameState} from './saver.acceptance.harness';
const begin = () => { vi.useFakeTimers(); vi.setSystemTime(0); };
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

test.each([false, true])('C5 B1 own edit survives departure during a re-bind flush (JSON=%s)', async jsonOnly => {
  begin();
  const h = await harness(connectPageSaver, false, false, {jsonOnly});
  h.responseDelay = jsonOnly ? 2000 : 400;
  await h.tick(100); if (!jsonOnly) h.edit(' first');
  await h.tick(100); h.rebind(); await h.tick(100); h.edit(' last');
  await h.tick(jsonOnly ? 500 : 200); h.disconnect(); await h.tick(5000);
  expect(h.puts.map(put => put.at)).toEqual(jsonOnly ? [200, 800] : [200, 500]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.destroy();
});

test('C5 B2 a pending second relay frame does not confirm the missing first frame', async () => {
  begin(); const h = await harness(connectPageSaver, true);
  const frames: Uint8Array[] = [];
  h.doc.on('update', update => frames.push(update));
  await h.tick(1000); h.edit(' first'); await h.tick(100); h.edit(' second');
  const peer = new Y.Doc(); Y.applyUpdate(peer, h.initial); Y.applyUpdate(peer, frames[1]);
  await h.tick(1900); h.overwrite(Y.encodeStateAsUpdate(peer));
  await h.tick(6000);
  expect(h.puts.map(put => put.at)).toEqual([9000]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); h.destroy(); peer.destroy();
});

test('C5 B3 departure flushes an observed erasure of previously durable own work', async () => {
  begin(); const h = await harness(connectPageSaver, true);
  await h.tick(1000); h.edit(); await h.tick(19100); h.overwrite();
  await h.tick(400); h.disconnect(); await h.tick(0);
  expect(h.puts.map(put => put.at)).toEqual([9000, 20500]);
  expect(sameState(h.doc, h.durable)).toBe(true); h.destroy();
});

test('C5 B4 granting write access seeds a JSON-only page immediately like main', async () => {
  begin(); const h = await harness(connectPageSaver, false, false, {jsonOnly: true, canWrite: false});
  await h.tick(200); h.rebind(true); await h.tick(0);
  expect(h.puts.map(put => put.at)).toEqual([200]);
  h.disconnect(); await h.tick(0); h.destroy();
});

test('C5 B5 an unreadable initial update cannot throw from saver setup', async () => {
  begin(); const doc = new Y.Doc(); doc.getText('t').insert(0, 'fallback');
  let conn: ReturnType<typeof connectPageSaver> | undefined;
  expect(() => { conn = connectPageSaver(doc, null, {canWrite: true, initialSnapshot: new Uint8Array([255]), save() {}}); }).not.toThrow();
  conn?.disconnect(); await vi.advanceTimersByTimeAsync(0); doc.destroy();
});

test('C5 B6 a late saved vector cannot contradict an observed stale snapshot', async () => {
  begin(); const h = await harness(connectPageSaver, true);
  h.edit(); const saved = Y.encodeStateVector(h.doc);
  await h.tick(1000); h.overwrite();
  await h.tick(400);
  h.awareness.getStates().set(0, {canWrite: true, saved: btoa(String.fromCharCode(...saved))});
  h.awareness.emit('change', [{added: [], updated: [0], removed: []}, 'test']);
  await h.tick(6600);
  expect(h.puts.map(put => put.at)).toEqual([8000]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); h.destroy();
});

test('C5 B7 a re-bind response preserves the newer binding edit debounce', async () => {
  begin(); const h = await harness(connectPageSaver, false, false, {jsonOnly: true});
  h.responseDelay = 1570;
  await h.tick(200); h.rebind(); await h.tick(1189); h.edit();
  await h.tick(1000);
  expect(h.puts.map(put => put.at)).toEqual([200, 1989]);
  h.disconnect(); await h.tick(4000); h.destroy();
});

test('C5 B4/B5/P3 all load paths follow main; viewers deliberately send no PUT', async () => {
  begin();
  const {loadOutcome} = await import('./saver.acceptance.harness');
  const {default: golden} = await import('./fixtures/saver-main-transcripts.json');
  for (const {scenario, puts} of golden.loadPaths) {
    expect(await loadOutcome(connectPageSaver, scenario as Parameters<typeof loadOutcome>[1]), JSON.stringify(scenario)).toEqual(scenario.access === 'viewer' ? [] : puts);
  }
});

test('C5 B7/P3 explicit re-bind parity and accepted retry/dedup differences', async () => {
  begin();
  const {rebindOutcome} = await import('./saver.acceptance.harness');
  const {default: golden} = await import('./fixtures/saver-main-transcripts.json');
  expect(await rebindOutcome(connectPageSaver, 'debounce')).toEqual(golden.rebind.debounce);
  expect(await rebindOutcome(connectPageSaver, 'early')).toEqual(golden.rebind.early);
  expect(await rebindOutcome(connectPageSaver, 'binary')).toEqual(golden.rebind.binary);
  expect(golden.rebind.reject).toEqual([200]);
  expect(await rebindOutcome(connectPageSaver, 'reject')).toEqual([200, 1400]);
  expect(golden.rebind.overlap).toEqual([200, 400, 600]);
  expect(await rebindOutcome(connectPageSaver, 'overlap')).toEqual([200]);
});

test.each([false, true])('C5 B8 oracle enumerates one ambiguous repair (peer commits last=%s)', async peerLast => {
  begin(); const h = await harness(connectPageSaver, false, false, {asyncEvents: true});
  h.latency = peerLast ? 0 : 1400;
  h.responseDelay = peerLast ? 2000 : 600;
  h.edit('a'); await h.tick(900);
  if (peerLast) h.edit('b');
  await h.tick(200); h.peerDelay = 300;
  if (peerLast) h.peerCommit(); else h.overwrite();
  await h.tick(10000);
  const redundant = h.puts.filter(put => put.covered);
  expect(redundant).toHaveLength(1);
  expect(redundant[0].ambiguousWindow).toBe(h.puts[0].commitId);
  expect(redundant[0].alternative).toHaveLength(2);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); h.destroy();
});

test('C5 B8 covering observation after a stale event settles the flight even when bytes equal its capture', async () => {
  begin(); const h = await harness(connectPageSaver, false, true);
  let release!: () => void; h.gate = new Promise<void>(resolve => { release = resolve; });
  h.edit(); await h.tick(600);
  await h.tick(200); h.overwrite();
  await h.tick(200); h.peerCommit();
  h.gate = undefined; release(); await h.tick(10000);
  expect(h.puts).toHaveLength(1);
  h.disconnect(); h.destroy();
});

test('C5 B6 a successful covering repair lets later fresh edits use vector confirmation', async () => {
  begin(); const h = await harness(connectPageSaver, true);
  h.edit(); await h.tick(9000); h.overwrite(); await h.tick(9000);
  expect(h.puts).toHaveLength(2);
  h.edit(); h.peerSnapshot(Y.encodeStateAsUpdate(h.doc));
  await h.tick(16000);
  expect(h.puts).toHaveLength(2);
  h.disconnect(); await h.tick(0); h.destroy();
});

test('C5 B8 updatedAt filtering distinguishes suppressed and delivered overwrites', async () => {
  begin(); const h = await harness(connectPageSaver, false, true, {updatedAt: true, asyncEvents: true});
  h.edit(); await h.tick(1000);
  h.overwrite(h.initial, 600); await h.tick(1000);
  expect(h.unobservedOverwrite).toBe(true);
  expect(h.puts).toHaveLength(1);
  h.overwrite(h.initial, 2000); await h.tick(1000);
  expect(h.puts).toHaveLength(2);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); h.destroy();
});

test('C5 B8 oracle rejects a second repair with no new ambiguity', async () => {
  begin();
  const mutant: typeof connectPageSaver = (doc, awareness, options) => connectPageSaver(doc, awareness, {...options, async save(capture) {
    await options.save(capture);
    if (capture?.repair) await options.save({...capture, repair: true});
  }});
  const h = await harness(mutant, false, false, {asyncEvents: true});
  h.latency = 1400; h.responseDelay = 600;
  h.edit(); await h.tick(1100); h.peerDelay = 300; h.overwrite(); await h.tick(10000);
  const covered = h.puts.filter(put => put.covered);
  expect(covered).toHaveLength(2);
  expect(covered[0].ambiguousWindow).toBe(h.puts[0].commitId);
  expect(covered[1].ambiguousWindow).toBeUndefined();
  h.disconnect(); h.destroy();
});

test('C5 B8 seed 579 has no hidden-payload exemption: coupled deletion is confirmed', async () => {
  begin();
  const {randomSession} = await import('./saver.acceptance.harness');
  const stats = {puts: 0, ambiguous: 0, hiddenPayload: 0, departureDuplicates: 0, unobserved: 0};
  expect(await randomSession(connectPageSaver, 579, true, true, true, stats)).toEqual([]);
  expect(stats.hiddenPayload).toBe(0);
});

test('C5 B6 a causally fresh own vector proves deletions co-delivered with its prefix', async () => {
  begin(); const h = await harness(connectPageSaver, true);
  h.replace(); await h.tick(9000); h.overwrite(); await h.tick(1000);
  h.edit(); h.peerSnapshot(Y.encodeStateAsUpdate(h.doc));
  await h.tick(16000);
  expect(h.puts).toHaveLength(1);
  h.disconnect(); h.destroy();
});

test('C5 B8 a hidden deletion-only frame yields the same saved vector and a real peer counterexample', async () => {
  begin(); const h = await harness(connectPageSaver, true, false, {asyncEvents: true});
  h.latency = 1000; h.responseDelay = 1000;
  h.delete(); await h.tick(8200); h.peerDelay = 200; h.overwrite();
  await h.tick(1900); h.edit(); await h.tick(100);
  h.peerDelay = null; h.peerCommit(); await h.tick(16000);
  const covered = h.puts.filter(put => put.covered);
  expect(covered).toHaveLength(1);
  expect(covered[0].ambiguityClass).toBe('hidden-payload');
  expect(covered[0].omittedFrames!.length).toBeGreaterThan(0);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); h.destroy();
});

test('C5 D1 departure does not wait for the old response or retry into an outage', async () => {
  begin(); const h = await harness(connectPageSaver);
  h.responseDelay = 1000;
  await h.tick(1000); h.edit(' first');
  await h.tick(700); h.rebind(); await h.tick(100); h.edit(' last');
  await h.tick(200); h.disconnect(); await h.tick(100); h.rejectUntil = 9000;
  await h.tick(10000);
  expect(h.puts.map(put => put.at)).toEqual([1600, 2000]);
  expect(sameState(h.doc, h.durable)).toBe(true); h.destroy();
});

test.each([true, false])('C5 D1 no departed request can overwrite a later peer save (rebind=%s)', async rebind => {
  begin(); const h = await harness(connectPageSaver, rebind);
  h.latency = rebind ? 1000 : 2000;
  await h.tick(1000); h.edit(' e1');
  if (rebind) { await h.tick(200); h.rebind(); await h.tick(100); h.edit(' e2'); }
  else { await h.tick(800); h.edit(' e2'); }
  await h.tick(2000 - Date.now()); h.disconnect(); await h.tick(0);
  // The healthy peer held e1/e2 and saved its subsequent e3 before leaving.
  const peer = new Y.Doc(); Y.applyUpdate(peer, Y.encodeStateAsUpdate(h.doc));
  const {blockText, findBlock} = await import('../model');
  await h.tick((rebind ? 2500 : 4000) - Date.now());
  blockText(findBlock(peer, 'p')!.block)!.insert(0, 'e3');
  await h.tick(600); h.peerSnapshot(Y.encodeStateAsUpdate(peer));
  await h.tick(10000);
  expect(h.puts.map(put => put.at)).toEqual(rebind ? [1200, 2000] : [1600, 2000]);
  expect(sameState(peer, h.durable)).toBe(true);
  peer.destroy(); h.destroy();
});

test.each([true, false])('C5 D2 rebound debounce may overlap the previous connection flight (JSON=%s)', async jsonOnly => {
  begin(); const h = await harness(connectPageSaver, false, false, {jsonOnly});
  h.responseDelay = jsonOnly ? 1570 : 2000;
  if (jsonOnly) { await h.tick(200); h.rebind(); await h.tick(200); h.edit(); }
  else { await h.tick(1000); h.edit(); await h.tick(1000); h.rebind(); await h.tick(300); h.edit(); }
  await h.tick(6000);
  expect(h.puts.map(put => put.at)).toEqual(jsonOnly ? [200, 1000] : [1600, 2900]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); await h.tick(3000); h.destroy();
});

test('C5 D3 stalled saver leaves peer work to the non-saver backstop', async () => {
  begin(); const h = await harness(connectPageSaver, true);
  await h.tick(3000); h.edit(); await h.tick(987); h.rebind();
  await h.tick(13); h.relay(); await h.tick(40000);
  expect(h.puts.map(put => put.at)).toEqual([3987, 11987]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.disconnect(); h.destroy();
});

test('C5-DEPART-ORDER an older own PUT preserves the departure PUT', async () => {
  begin(); const h = await harness(connectPageSaver, false, false, {persist: revisionedCommit});
  let release!: () => void;
  h.gate = new Promise<void>(resolve => { release = resolve; });
  await h.tick(1000); h.edit(' first'); await h.tick(800); h.edit(' last');
  h.gate = undefined;
  await h.tick(200); h.disconnect(); await h.tick(0);
  expect(h.puts.map(put => put.at)).toEqual([1600, 2000]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  await h.tick(600); release(); await h.tick(10000);
  expect(h.puts.map(put => put.at)).toEqual([1600, 2000]);
  expect(sameState(h.doc, h.durable)).toBe(true); // server union needs no live holder
  const reload = new Y.Doc(); Y.applyUpdate(reload, h.durable);
  const {blockText, findBlock} = await import('../model');
  expect(blockText(findBlock(reload, 'p')!.block)!.toString()).toBe('base first last');
  reload.destroy(); h.destroy();
});

test('C5 D1 departure retries an identical in-flight capture that may later be rejected', async () => {
  begin(); const h = await harness(connectPageSaver);
  h.latency = 1000; h.rejectNext = true;
  h.edit(); await h.tick(800); h.latency = 0;
  h.disconnect(); await h.tick(5000);
  expect(h.puts.map(put => put.at)).toEqual([600, 800]);
  expect(sameState(h.doc, h.durable)).toBe(true);
  h.destroy();
});

test('C5 D4 ambiguity enumeration rejects oversized windows before factorial work', async () => {
  begin();
  const mutant: typeof connectPageSaver = (doc, awareness, options) => connectPageSaver(doc, awareness, {...options, async save(capture) {
    await options.save(capture); await options.save({...capture, repair: true});
  }});
  const h = await harness(mutant); h.responseDelay = 1000;
  h.edit(); await h.tick(700);
  for (let i = 0; i < 12; i++) { h.peerCommit(); await h.tick(10); }
  await h.tick(1000);
  expect(h.oracleErrors[0]?.message).toContain('13 commits (maximum 12)');
  h.disconnect(); await h.tick(0); h.destroy();
});

test('C5 D1/P4 departure during an ambiguous repair allows exactly one parallel departure duplicate', async () => {
  begin(); const h = await harness(connectPageSaver, false, false, {asyncEvents: true});
  h.responseDelay = 2000;
  h.edit('a'); await h.tick(900); h.edit('b');
  await h.tick(200); h.peerDelay = 300; h.peerCommit();
  await h.tick(2200); h.disconnect(); await h.tick(10000);
  expect(h.puts.filter(put => put.departureDuplicate !== undefined)).toHaveLength(1);
  const windows = h.puts.filter(put => put.covered && put.departureDuplicate === undefined).map(put => put.ambiguousWindow);
  expect(windows.every(window => window !== undefined)).toBe(true);
  expect(new Set(windows).size).toBe(windows.length);
  expect(sameState(h.doc, h.durable)).toBe(true); h.destroy();
});

test.each([false, true])('C5 E2 rejected JSON seed uses repair backoff unless a user edited (edit=%s)', async edited => {
  begin(); const h = await harness(connectPageSaver, false, false, {jsonOnly: true});
  h.rejectUntil = 100000; h.latency = 50;
  if (edited) { await h.tick(100); h.edit(); }
  await h.tick(200 - Date.now()); h.rebind(); await h.tick(43000);
  expect(h.puts.map(put => put.at)).toEqual(edited
    ? Array.from({length: 67}, (_, i) => 200 + 650 * i)
    : [200, 1450, 3900, 8750, 18400, 37650]);
  if (!edited) {
    await h.tick(60000);
    expect(h.puts.map(put => put.at)).toEqual([200, 1450, 3900, 8750, 18400, 37650, 67700, 97750]);
  }
  h.disconnect(); await h.tick(100); h.destroy();
});

test('C5-DEPART-PEER departure capture preserves a later peer edit after both leave', async () => {
  begin(); const h = await harness(connectPageSaver, false, false, {persist: revisionedCommit}); h.latency = 2000;
  const {Awareness} = await import('y-protocols/awareness');
  const {blockText, findBlock} = await import('../model');
  const peer = new Y.Doc(); Y.applyUpdate(peer, h.initial); peer.clientID = h.doc.clientID + 1;
  const awareness = new Awareness(peer);
  awareness.getStates().set(h.doc.clientID, {canWrite: true});
  const times: number[] = [];
  const connection = connectPageSaver(peer, awareness, {canWrite: true, initialSnapshot: h.initial, async save() {
    times.push(Date.now()); const capture = Y.encodeStateAsUpdate(peer);
    await new Promise<void>(resolve => setTimeout(resolve, 30));
    h.peerSnapshot(capture);
  }});
  const relay = (update: Uint8Array) => Y.applyUpdate(peer, update, 'net');
  h.doc.on('update', relay);
  await h.tick(1000); h.edit(' a1'); await h.tick(1000); h.edit(' a2');
  await h.tick(500); h.disconnect(); await h.tick(20);
  awareness.getStates().delete(h.doc.clientID);
  awareness.emit('change', [{added: [], updated: [], removed: [h.doc.clientID]}, 'test']);
  await h.tick(480); blockText(findBlock(peer, 'p')!.block)!.insert(0, 'b1 ');
  await h.tick(1000); connection.disconnect(); // B leaves4000 after committing3630
  expect(sameState(peer, h.durable)).toBe(true);
  await h.tick(500);
  expect(h.puts.map(put => put.at)).toEqual([1600, 2500]);
  expect(times).toEqual([2520, 3600]);
  const reload = new Y.Doc(); Y.applyUpdate(reload, h.durable);
  expect(blockText(findBlock(reload, 'p')!.block)!.toString()).toBe('b1 base a1 a2');
  expect(sameState(peer, h.durable)).toBe(true);
  h.doc.off('update', relay); awareness.destroy(); peer.destroy(); reload.destroy(); h.destroy();
});


test('C5 E3 a rebind duplicate receives no departure exemption', async () => {
  begin(); let duplicate = false;
  const mutant: typeof connectPageSaver = (doc, awareness, options) => {
    const connection = connectPageSaver(doc, awareness, options);
    return {...connection, disconnect() { connection.disconnect(); if (duplicate) void options.save({repair: true}); }};
  };
  const h = await harness(mutant, false, false, {asyncEvents: true});
  h.responseDelay = 2000;
  h.edit('a'); await h.tick(900); h.edit('b');
  await h.tick(200); h.peerDelay = 300; h.peerCommit();
  await h.tick(2200); duplicate = true; h.rebind(); duplicate = false;
  await h.tick(10000);
  const put = h.puts.find(item => item.at === 3300)!;
  expect(put.covered).toBe(true);
  expect(put.departureDuplicate).toBeUndefined();
  expect(put.ambiguousWindow).toBeUndefined(); // strict P4 rejects this mutant
  h.disconnect(); await h.tick(0); h.destroy();
});

test('C5 E2 seed backoff survives rebind and a user edit restores ordinary timing', async () => {
  begin(); const h = await harness(connectPageSaver, false, false, {jsonOnly: true});
  h.rejectUntil = 100000; h.latency = 50;
  await h.tick(200); h.rebind(); await h.tick(300); h.rebind();
  await h.tick(1500); expect(h.puts.map(put => put.at)).toEqual([200, 500]);
  h.edit(); await h.tick(600);
  expect(h.puts.map(put => put.at)).toEqual([200, 500, 2600]);
  h.disconnect(); await h.tick(100); h.destroy();
});

test('C5 E1 same-binding departure preserves the solo edit main skips', async () => {
  begin(); const h = await harness(connectPageSaver); h.latency = 2000;
  await h.tick(1000); h.edit(' a1'); await h.tick(1000); h.edit(' a2');
  await h.tick(500); h.disconnect(); await h.tick(5000);
  expect(h.puts.map(put => put.at)).toEqual([1600, 2500]);
  expect(sameState(h.doc, h.durable)).toBe(true); h.destroy();
});

test('C5 E2 edits present before binding a binary snapshot retain ordinary retries', async () => {
  begin(); let first = true;
  const connector: typeof connectPageSaver = (doc, awareness, options) => {
    if (first) { first = false; doc.transact(() => doc.getText('before-bind').insert(0, 'user edit'), 'local'); }
    return connectPageSaver(doc, awareness, options);
  };
  const h = await harness(connector); h.rejectUntil = 100000;
  await h.tick(200); h.rebind(); await h.tick(1300);
  expect(h.puts.map(put => put.at)).toEqual([200, 800, 1400]);
  h.disconnect(); await h.tick(0); h.destroy();
});
