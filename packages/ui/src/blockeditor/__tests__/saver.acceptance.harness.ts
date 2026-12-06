import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {vi} from 'vitest';
import type {connectPageSaver, ConnectSaverOptions, SaverConnection} from '../saver';
import {blockText, createDoc, findBlock, type BlockDocSnapshot} from '../model';
import {projectBlockPageSnapshot} from '../saveProjection';
import {registerLocalHistory} from '../localHistoryOrigin';

type Connection = Omit<SaverConnection, 'observeServerSnapshot'> & Partial<Pick<SaverConnection, 'observeServerSnapshot'>>;
export type Connector = (doc: Y.Doc, awareness: Awareness | null, options: ConnectSaverOptions) => Connection;
export type Put = {at: number; repair: boolean; committed?: number; accepted?: number; rejected?: number; covered: boolean};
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

export async function harness(connect: Connector, nonSaver = false, selfEcho = false, config: {jsonOnly?: boolean; initiallySolo?: boolean; asyncEvents?: boolean} = {}) {
  const doc = createDoc([{id: 'p', type: 'paragraph', text: 'base'}]);
  const awareness = new Awareness(doc);
  if (nonSaver) awareness.getStates().set(0, {canWrite: true});
  const text = blockText(findBlock(doc, 'p')!.block)!;
  const history = new Y.UndoManager(text, {trackedOrigins: new Set(['local']), captureTimeout: 0});
  const unregister = registerLocalHistory(doc, history);
  const initial = Y.encodeStateAsUpdate(doc);
  let durable: Uint8Array = config.jsonOnly ? new Uint8Array([0, 0]) : initial;
  let evidence = [durable];
  let confirmedVector = new Map<number, number>();
  let lastConfirmation: string | undefined;
  const projectedInitial = await projectBlockPageSnapshot(doc, base);
  let lastJson = JSON.stringify(config.jsonOnly ? {...projectedInitial, blockdoc: {...projectedInitial.blockdoc as BlockDocSnapshot, update: undefined}} : projectedInitial);
  let observations = 0;
  let onObservation: ((ownEcho: boolean) => void) | undefined;
  let externalCommit = 0;
  let observedCommit = 0;
  let durableIsExternal = false;
  let lastObservation = durable;
  let lastOutgoing: Uint8Array | undefined;
  const pendingOwn: Uint8Array[] = config.jsonOnly ? [initial] : [];
  let ages: Array<{update: Uint8Array; at: number}> = config.jsonOnly ? [{update: initial, at: Date.now()}] : [];
  const knownCovers = () => coversChange(Y.encodeStateAsUpdate(doc));
  const coversChange = (change: Uint8Array) => evidence.every(snapshot => {
    const vector = Y.decodeStateVector(Y.encodeStateVectorFromUpdate(snapshot));
    for (const [client, clock] of confirmedVector) vector.set(client, Math.max(vector.get(client) ?? 0, clock));
    const deletes = Y.decodeUpdate(snapshot).ds;
    const delta = Y.decodeUpdate(change);
    if (delta.structs.some(item => (vector.get(item.id.client) ?? 0) < item.id.clock + item.length)) return false;
    for (const [client, ranges] of delta.ds.clients) for (const {clock, len} of ranges) {
      for (let index = clock; index < clock + len; index++) if (!Y.isDeleted(deletes, Y.createID(client, index))) return false;
    }
    return true;
  });
  const refreshEvidence = () => {
    ages = ages.filter(item => !coversChange(item.update));
    for (let i = pendingOwn.length - 1; i >= 0; i--) if (coversChange(pendingOwn[i])) pendingOwn.splice(i, 1);
  };
  const puts: Put[] = [];
  let latency = 0;
  let responseDelay = 0;
  let echoDelay: number | null = 0;
  let peerDelay: number | null = 0;
  const events = new Set<ReturnType<typeof setTimeout>>();
  const deliver = (snapshot: Uint8Array, delay: number | null, relevant = () => true, commit = 0) => {
    if (delay == null) return;
    if (!config.asyncEvents && delay === 0) { if (!disconnected && relevant()) observe(snapshot, commit); return; }
    const timer = setTimeout(() => { events.delete(timer); if (!disconnected && relevant()) observe(snapshot, commit); }, delay);
    events.add(timer);
  };
  let rejectUntil = 0;
  let gate: Promise<void> | undefined;
  let active = 0;
  let pending = false;
  let disconnected = false;
  const options: ConnectSaverOptions & {initialSnapshot: Uint8Array | null} = {
    canWrite: true,
    initialSnapshot: config.jsonOnly ? null : initial,
    onPending() { pending = true; },
    onPersisted() { pending = false; },
    async save(options) {
      const projected = await projectBlockPageSnapshot(doc, base);
      const capture = bytes(projected);
      options?.onCaptured?.(capture);
      lastOutgoing = capture;
      const json = JSON.stringify(projected);
      if (!options?.repair && json === lastJson) return;
      const put: Put = {at: Date.now(), repair: options?.repair ?? false, covered: knownCovers()};
      puts.push(put);
      active++;
      const observedAtStart = observations;
      try {
        if (gate) await gate;
        if (latency) await new Promise<void>(resolve => setTimeout(resolve, latency));
        if (Date.now() < rejectUntil) { put.rejected = Date.now(); throw new Error('offline'); }
        durable = capture; durableIsExternal = false;
        put.committed = Date.now();
        if (selfEcho) deliver(capture, echoDelay, () => !config.asyncEvents || put.accepted === undefined);
        if (responseDelay) await new Promise<void>(resolve => setTimeout(resolve, responseDelay));
        confirmedVector = new Map();
        evidence = observations === observedAtStart ? [capture] : [capture, lastObservation];
        refreshEvidence();
        put.accepted = Date.now();
        lastJson = json;
      } finally { active--; }
    },
  };
  const onChange = (update: Uint8Array, origin: unknown) => {
    if (origin === 'server') return;
    ages.push({update, at: Date.now()});
    if (origin === 'local' || origin == null || origin === history) pendingOwn.push(update);
    refreshEvidence();
  };
  doc.on('update', onChange);
  let connection = connect(doc, config.initiallySolo ? null : awareness, options);
  function observe(snapshot: Uint8Array, commit = 0) {
    observedCommit = Math.max(observedCommit, commit);
    // Production receives snapshot content, not authenticated writer identity.
    const replica = new Y.Doc(); Y.applyUpdate(replica, snapshot);
    const echo = lastOutgoing !== undefined && sameState(replica, lastOutgoing);
    replica.destroy();
    if (!echo) { observations++; lastObservation = snapshot; }
    confirmedVector = new Map();
    evidence = [snapshot];
    Y.applyUpdate(doc, snapshot, 'server');
    connection.observeServerSnapshot?.(snapshot);
    ages.push({update: Y.encodeStateAsUpdate(doc), at: Date.now()});
    refreshEvidence();
    onObservation?.(echo);
  }
  function confirm() {
    if (!nonSaver) return;
    const saved = b64(Y.encodeStateVectorFromUpdate(durable));
    if (saved !== lastConfirmation) {
      lastConfirmation = saved;
      for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVectorFromUpdate(durable))) confirmedVector.set(client, Math.max(confirmedVector.get(client) ?? 0, clock));
      refreshEvidence();
    }
    awareness.getStates().set(0, {canWrite: true, saved});
    awareness.emit('change', [{added: [], updated: [0], removed: []}, 'test']);
  }
  return {
    doc, text, awareness, history, initial, puts,
    get connection() { return connection; },
    rebind() { connection.disconnect(); connection = connect(doc, awareness, options); },
    get durable() { return durable; },
    get covered() { return knownCovers(); },
    set onObservation(callback: (ownEcho: boolean) => void) { onObservation = callback; },
    get unobservedOverwrite() { return durableIsExternal && observedCommit < externalCommit; },
    get mustFlush() { refreshEvidence(); return !nonSaver || pendingOwn.length > 0 || ages.some(item => Date.now() - item.at >= 8000); },
    get active() { return active; }, get pending() { return pending; },
    set latency(ms: number) { latency = ms; },
    set responseDelay(ms: number) { responseDelay = ms; },
    set echoDelay(ms: number | null) { echoDelay = ms; },
    set peerDelay(ms: number | null) { peerDelay = ms; },
    set rejectUntil(at: number) { rejectUntil = at; },
    get rejectUntil() { return rejectUntil; },
    set gate(promise: Promise<void> | undefined) { gate = promise; },
    tick: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    observe, confirm,
    overwrite(snapshot = initial) { durable = snapshot; durableIsExternal = true; deliver(snapshot, peerDelay, undefined, ++externalCommit); },
    peerCommit() { durable = Y.encodeStateAsUpdate(doc); durableIsExternal = true; confirm(); deliver(durable, peerDelay, undefined, ++externalCommit); },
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
    destroy() { events.forEach(timer => clearTimeout(timer)); doc.off('update', onChange); unregister(); history.destroy(); awareness.destroy(); doc.destroy(); },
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

export type Violation = {seed: number; role: string; property: 'P1' | 'P2' | 'P4' | 'unobserved'; at: number; detail: string};
export async function randomSession(connect: typeof connectPageSaver, seed: number, nonSaver: boolean, confirming: boolean, transport = false) {
  vi.setSystemTime(0);
  const random = rng(seed);
  const jsonOnly = transport && seed % 4 === 0;
  const h = await harness(connect, nonSaver, seed % 2 === 0, {jsonOnly, initiallySolo: jsonOnly, asyncEvents: transport});
  if (jsonOnly) { await h.tick(200); h.rebind(); await h.tick(0); }
  if (transport) {
    h.responseDelay = random(3001);
    h.echoDelay = seed % 3 === 0 ? null : random(3001);
    h.peerDelay = seed % 5 === 0 ? null : random(3001);
  }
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
  h.onObservation = ownEcho => {
    if (!ownEcho && !h.covered) { changeAt = Date.now(); due = changeAt + interval; }
  };
  // P2 allows main's completion/rejection restart, including an older request
  // that was in flight when the pending change arrived. Never flag blocked PUTs.
  const check = () => {
    if (h.covered) { due = undefined; ownUnsaved = false; }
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
    if (op === 9) {
      h.latency = random(3001);
      if (transport && i % 3 === 0) h.rebind();
    }
    if ((((op <= 4 || (op === 7 && due !== undefined)) && !sameState(h.doc, before)) || (op === 8 && !transport)) && !h.covered) {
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
  const mustFlush = h.mustFlush;
  h.disconnect();
  await h.tick(10000);
  if (mustFlush && !sameState(h.doc, h.durable)) issue(h.unobservedOverwrite ? 'unobserved' : 'P1', 'persisted-only reload differs after successful flush opportunity');

  const settledPuts = h.puts.length;
  await h.tick(60000);
  if (h.puts.length !== settledPuts || h.active) issue('P4', 'not quiescent after departure');
  if (h.puts.some(put => put.covered)) issue('P4', 'PUT while last known durable snapshot covers the document');
  h.destroy();
  return violations;
}

export const jsonOpenCases = [false, true].flatMap(nonSaver => [false, true].flatMap(rebind => [false, true].flatMap(edit => [150, 450, 10000].map(leaveAt => ({nonSaver, rebind, edit, leaveAt})))));
export async function jsonOpenOutcome(connect: Connector, scenario: typeof jsonOpenCases[number]) {
  vi.setSystemTime(0);
  const h = await harness(connect, scenario.nonSaver, false, {jsonOnly: true, initiallySolo: scenario.rebind});
  await h.tick(100);
  if (scenario.edit) h.edit();
  if (scenario.rebind && scenario.leaveAt >= 200) { await h.tick(100); h.rebind(); await h.tick(0); }
  await h.tick(scenario.leaveAt - Date.now());
  h.disconnect(); await h.tick(0);
  const outcome = {puts: h.puts.map(put => put.at), durable: sameState(h.doc, h.durable)};
  h.destroy(); return outcome;
}
