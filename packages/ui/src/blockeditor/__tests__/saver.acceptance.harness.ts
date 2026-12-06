import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {vi} from 'vitest';
import type {connectPageSaver, ConnectSaverOptions, SaverConnection} from '../saver';
import {blockText, createDoc, findBlock, type BlockDocSnapshot} from '../model';
import {projectBlockPageSnapshot} from '../saveProjection';
import {registerLocalHistory} from '../localHistoryOrigin';

type Connection = Omit<SaverConnection, 'observeServerSnapshot'> & Partial<Pick<SaverConnection, 'observeServerSnapshot'>>;
export type Connector = (doc: Y.Doc, awareness: Awareness | null, options: ConnectSaverOptions) => Connection;
export type Put = {at: number; repair: boolean; accepted?: number; rejected?: number; covered: boolean};
const base = {editorjs: {blocks: []}, values: [], names: []};
const bytes = (snapshot: Awaited<ReturnType<typeof projectBlockPageSnapshot>>) =>
  Uint8Array.from(atob((snapshot.blockdoc as BlockDocSnapshot).update), char => char.charCodeAt(0));
const b64 = (update: Uint8Array) => btoa(String.fromCharCode(...update));

// Independent semantic oracle: state vectors AND delete sets, not visible text.
export function sameState(left: Y.Doc, right: Uint8Array): boolean {
  const replica = new Y.Doc();
  Y.applyUpdate(replica, right);
  const same = Y.equalSnapshots(Y.snapshot(left), Y.snapshot(replica));
  replica.destroy();
  return same;
}
export function covers(doc: Y.Doc, update: Uint8Array): boolean {
  const replica = new Y.Doc();
  Y.applyUpdate(replica, update);
  const before = Y.snapshot(replica);
  Y.applyUpdate(replica, Y.encodeStateAsUpdate(doc));
  const covered = Y.equalSnapshots(before, Y.snapshot(replica));
  replica.destroy();
  return covered;
}

export async function harness(connect: Connector, nonSaver = false, selfEcho = false) {
  const doc = createDoc([{id: 'p', type: 'paragraph', text: 'base'}]);
  const awareness = new Awareness(doc);
  if (nonSaver) awareness.getStates().set(0, {canWrite: true});
  const text = blockText(findBlock(doc, 'p')!.block)!;
  const history = new Y.UndoManager(text, {trackedOrigins: new Set(['local']), captureTimeout: 0});
  const unregister = registerLocalHistory(doc, history);
  let durable = Y.encodeStateAsUpdate(doc);
  let known = durable;
  let lastJson = JSON.stringify(await projectBlockPageSnapshot(doc, base));
  const initial = durable;
  const puts: Put[] = [];
  let latency = 0;
  let rejectUntil = 0;
  let gate: Promise<void> | undefined;
  let active = 0;
  let pending = false;
  let disconnected = false;
  const connection = connect(doc, awareness, {
    canWrite: true,
    onPending() { pending = true; },
    onPersisted() { pending = false; },
    async save(options) {
      const projected = await projectBlockPageSnapshot(doc, base);
      const capture = bytes(projected);
      options?.onCaptured?.(capture);
      const json = JSON.stringify(projected);
      if (!options?.repair && json === lastJson) return;
      const put: Put = {at: Date.now(), repair: options?.repair ?? false, covered: covers(doc, known)};
      puts.push(put);
      active++;
      try {
        if (gate) await gate;
        if (latency) await new Promise<void>(resolve => setTimeout(resolve, latency));
        if (Date.now() < rejectUntil) { put.rejected = Date.now(); throw new Error('offline'); }
        durable = capture;
        known = capture; // successful responses acknowledge the actual capture
        put.accepted = Date.now();
        lastJson = json;
        if (selfEcho && !disconnected) observe(capture);
      } finally { active--; }
    },
  });
  function observe(snapshot: Uint8Array) {
    known = snapshot;
    Y.applyUpdate(doc, snapshot, 'server');
    connection.observeServerSnapshot?.(snapshot);
  }
  function confirm() {
    if (!nonSaver) return;
    awareness.getStates().set(0, {canWrite: true, saved: b64(Y.encodeStateVectorFromUpdate(durable))});
    awareness.emit('change', [{added: [], updated: [0], removed: []}, 'test']);
  }
  return {
    doc, text, awareness, history, connection, initial, puts,
    get durable() { return durable; }, get known() { return known; },
    get active() { return active; }, get pending() { return pending; },
    set latency(ms: number) { latency = ms; },
    set rejectUntil(at: number) { rejectUntil = at; },
    get rejectUntil() { return rejectUntil; },
    set gate(promise: Promise<void> | undefined) { gate = promise; },
    tick: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    observe, confirm,
    overwrite(snapshot = initial) { durable = snapshot; observe(snapshot); },
    peerCommit() { durable = Y.encodeStateAsUpdate(doc); confirm(); observe(durable); },
    peerSnapshot(snapshot: Uint8Array) { durable = snapshot; confirm(); },
    edit(insert = 'x') { doc.transact(() => text.insert(text.length, insert), 'local'); },
    delete() { if (text.length) doc.transact(() => text.delete(0, 1), 'local'); },
    replace() { doc.transact(() => { if (text.length) text.delete(0, 1); text.insert(0, 'r'); }, 'local'); },
    relay() {
      const peer = new Y.Doc();
      Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      blockText(findBlock(peer, 'p')!.block)!.insert(0, 'P');
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer), 'net');
      peer.destroy();
    },
    disconnect() { disconnected = true; connection.disconnect(); },
    destroy() { unregister(); history.destroy(); awareness.destroy(); doc.destroy(); },
  };
}

export function rng(seed: number) {
  let state = seed || 1;
  return (max: number) => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) % max;
  };
}

export const paritySeeds = Array.from({length: 16}, (_, index) => index + 1);
// No peer or stale observation, including optional self-echo, in-flight edits,
// deletion/undo, outages and departure. The reference is generated from git main.
export async function soloOutcome(connect: Connector, seed: number) {
  vi.setSystemTime(0);
  const random = rng(seed);
  const h = await harness(connect, false, seed % 2 === 0);
  h.latency = random(3001);
  h.rejectUntil = random(45001);
  for (let i = 0; i < 12; i++) {
    switch (random(5)) {
    case 0: h.delete(); break;
    case 1: h.replace(); break;
    case 2: h.history.undo(); break;
    case 3: h.history.redo(); break;
    default: h.edit(); break;
    }
    await h.tick(random(3001));
  }
  // Permit the outage to end before random navigation; in-flight edits still occur.
  await h.tick(Math.max(0, h.rejectUntil - Date.now()) + random(5001));
  const disconnectAt = Date.now();
  h.disconnect();
  await h.tick(6500);
  const outcome = {puts: h.puts.map(put => put.at), disconnectAt, durable: sameState(h.doc, h.durable)};
  h.destroy();
  return outcome;
}

export async function soloTranscript(connect: Connector, seed: number) {
  return (await soloOutcome(connect, seed)).puts;
}

// A rejected PUT completes while a newer edit's debounce is already armed.
// The round-6 ruling preserves main: restart debounce from rejection (1700).
export async function retryDeadlineTranscript(connect: Connector) {
  vi.setSystemTime(0);
  const h = await harness(connect);
  h.latency = 500;
  h.rejectUntil = 1200;
  h.edit();
  await h.tick(900);
  h.edit();
  await h.tick(1500);
  const times = h.puts.map(put => put.at);
  h.disconnect(); await h.tick(1000); h.destroy();
  return times;
}

// Shared with the git-main generator: the same deletion schedules act as a
// mutation control without vendoring or adding switches to production's saver.
export async function deletionOutcome(connect: Connector, laterInsert: boolean) {
  vi.setSystemTime(0);
  const h = await harness(connect, true);
  h.peerCommit();
  h.delete();
  if (laterInsert) {
    let insertion!: Uint8Array;
    const capture = (update: Uint8Array) => { insertion = update; };
    h.doc.on('update', capture);
    h.edit();
    h.doc.off('update', capture);
    const peer = new Y.Doc();
    Y.applyUpdate(peer, h.initial);
    Y.applyUpdate(peer, insertion); // relay dropped the deletion
    h.peerSnapshot(Y.encodeStateAsUpdate(peer));
    peer.destroy();
  } else h.awareness.setLocalStateField('cursor', {anchor: 0});
  await h.tick(60000);
  const beforeDeparture = sameState(h.doc, h.durable);
  h.disconnect(); await h.tick(0);
  const outcome = {puts: h.puts.map(put => put.at), beforeDeparture, afterDeparture: sameState(h.doc, h.durable)};
  h.destroy();
  return outcome;
}

export type Violation = {seed: number; role: string; property: 'P1' | 'P2' | 'P4'; at: number; detail: string};
export async function randomSession(connect: typeof connectPageSaver, seed: number, nonSaver: boolean, confirming: boolean) {
  vi.setSystemTime(0);
  const random = rng(seed);
  const h = await harness(connect, nonSaver, seed % 2 === 0);
  h.latency = random(3001);
  h.rejectUntil = random(45001);
  const violations: Violation[] = [];
  const role = nonSaver ? confirming ? 'confirming' : 'stalled' : 'saver';
  const issue = (property: Violation['property'], detail: string) => violations.push({seed, role, property, at: Date.now(), detail});
  let due: number | undefined;
  let ownUnsaved = false;
  let seenPuts = 0;
  let changeAt = 0;
  const interval = nonSaver ? 8000 : 600;
  // P2 allows main's completion/rejection restart, including an older request
  // that was in flight when the pending change arrived. Never flag blocked PUTs.
  const check = () => {
    if (covers(h.doc, h.known)) { due = undefined; ownUnsaved = false; }
    if (h.puts.length > seenPuts) {
      seenPuts = h.puts.length;
      due = undefined;
    }
    if (due !== undefined) {
      for (const put of h.puts) {
        const completed = put.accepted ?? put.rejected;
        if (completed !== undefined && completed >= changeAt && (put.at <= changeAt || put.rejected !== undefined)) {
          due = Math.max(due, completed + interval);
        }
      }
    }
    if (due !== undefined && Date.now() >= due && !h.active) {
      const last = h.puts[h.puts.length - 1];
      const pureRepairCooldown = last?.repair && last.rejected !== undefined && !ownUnsaved;
      if (!pureRepairCooldown) {
        issue('P2', `no attempt by deadline ${due}; inFlight=${h.active}`);
      }
      due = undefined;
    }
  };
  for (let i = 0, steps = 12 + random(20); i < steps; i++) {
    const op = random(10);
    const before = Y.encodeStateAsUpdate(h.doc);
    if (op === 0) h.edit();
    if (op === 1) h.delete();
    if (op === 2) h.replace();
    if (op === 3) h.history.undo();
    if (op === 4) h.history.redo();
    if (op === 5) h.awareness.setLocalStateField('cursor', {anchor: i});
    if (op === 6) { if (confirming) h.peerCommit(); else h.confirm(); }
    if (op === 7) h.relay();
    if (op === 8) h.overwrite();
    if (op === 9) h.latency = random(3001);
    if ((((op <= 4 || (op === 7 && due !== undefined)) && !sameState(h.doc, before)) || op === 8) && !covers(h.doc, h.known)) {
      if (op <= 4) ownUnsaved = true;
      changeAt = Date.now();
      due = changeAt + interval;
    }
    // Observe deadlines exactly, not only at coarse randomized input instants.
    const until = Date.now() + random(9001);
    if (due !== undefined && due > Date.now() && due <= until) { await h.tick(due - Date.now()); check(); }
    await h.tick(until - Date.now());
    check();
  }
  // Random disconnect; guarantee a successful final flush is possible. No external
  // writer commits at/after departure. Compare vector+deletions on persisted-only reload.
  h.rejectUntil = 0;
  h.disconnect();
  await h.tick(6500);
  if (!sameState(h.doc, h.durable)) issue('P1', 'persisted-only reload differs after successful flush opportunity');

  const settledPuts = h.puts.length;
  await h.tick(60000);
  if (h.puts.length !== settledPuts || h.active) issue('P4', 'not quiescent after departure');
  if (h.puts.some(put => put.covered)) issue('P4', 'PUT while last known durable snapshot covers the document');
  h.destroy();
  return violations;
}
