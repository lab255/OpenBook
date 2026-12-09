import {PageTrashedError} from '@book.dev/sdk';
import * as Y from 'yjs';
import {Awareness} from 'y-protocols/awareness';
import {vi} from 'vitest';
import type {ConnectSaverOptions, SaverConnection} from '../saver';
import {blockText, createDoc, createSeededDoc, decodeSnapshot, findBlock, type BlockDocSnapshot} from '../model';
import {projectBlockPageSnapshot} from '../saveProjection';
import {registerLocalHistory} from '../localHistoryOrigin';

type Connection = Omit<SaverConnection, 'observeServerSnapshot' | 'flush' | 'resume'> & Partial<Pick<SaverConnection, 'observeServerSnapshot' | 'flush' | 'resume'>>;
export type Connector = (doc: Y.Doc, awareness: Awareness | null, options: ConnectSaverOptions) => Connection;
export type Put = {departureDuplicate?: number; at: number; repair: boolean; committed?: number; accepted?: number; rejected?: number; covered: boolean; commitId?: number; responseOrder?: number; ambiguousWindow?: number; alternative?: number[]; pendingAlternative?: number[]; ambiguityClass?: 'commit-order' | 'hidden-payload'; omittedFrames?: number[]; startedOrder?: number};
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

export type LoadKind = 'binary' | 'json' | 'legacy' | 'null' | 'empty' | 'bad-base64' | 'bad-update';
export async function harness(connect: Connector, nonSaver = false, selfEcho = false, config: {persist?: (stored: Uint8Array, incoming: Uint8Array) => Uint8Array; jsonOnly?: boolean; initiallySolo?: boolean; asyncEvents?: boolean; canWrite?: boolean; updatedAt?: boolean; loadKind?: LoadKind} = {}) {
  const kind = config.loadKind ?? (config.jsonOnly ? 'json' : 'binary');
  const seeded = kind === 'legacy' || kind === 'null';
  const jsonOnly = !seeded && kind !== 'binary';
  const blocks = [{id: 'p', type: 'paragraph', text: kind === 'null' ? '' : 'base'}];
  const doc = seeded ? createSeededDoc(blocks) : kind === 'bad-base64' || kind === 'bad-update' || kind === 'empty'
    ? decodeSnapshot({v: 1, blocks: blocks.map(block => ({...block, text: [{t: block.text}]})), update: kind === 'empty' ? '' : kind === 'bad-base64' ? '%%%' : '/w=='} as BlockDocSnapshot)
    : createDoc(blocks);
  const awareness = new Awareness(doc);
  if (nonSaver) awareness.getStates().set(0, {canWrite: true});
  const text = blockText(findBlock(doc, 'p')!.block)!;
  const history = new Y.UndoManager(text, {trackedOrigins: new Set(['local']), captureTimeout: 0});
  const unregister = registerLocalHistory(doc, history);
  const initial = Y.encodeStateAsUpdate(doc);
  // The oracle is an applied replica of the most recent server commit whose
  // response/event was delivered. Commit order comes from the simulated server,
  // never from the saver's capture/observation intersection or echo heuristic.
  let order = 0;
  const frames: Array<{id: number; at: number; update: Uint8Array; deletions: Y.Snapshot['ds']}> = [];
  type Commit = {id: number; at: number; order: number; vector: string; update: Uint8Array; stamp: number; state: Y.Snapshot; source: 'initial' | 'own' | 'peer'; frames: number[]};
  const commits: Commit[] = [];
  const deliveries: Array<{commit: number; at: number; kind: 'event' | 'response' | 'vector'; order: number; held: Y.Snapshot}> = [];
  const commit = (update: Uint8Array, source: Commit['source'], stamp = Date.now()): Commit => {
    if (source !== 'initial' && config.persist) update = config.persist(server.update, update);
    const replica = new Y.Doc(); Y.applyUpdate(replica, update);
    const entry = {id: commits.length, at: Date.now(), order: ++order, vector: b64(Y.encodeStateVector(replica)), update, stamp, state: Y.snapshot(replica), source, frames: frames.map(frame => frame.id)};
    replica.destroy(); commits.push(entry); return entry;
  };
  let server = commit(jsonOnly ? new Uint8Array([0, 0]) : initial, 'initial');
  let known = server;
  let watermark = -Infinity;
  let vectorEvidence: Commit | undefined;
  let onObservation: ((ownEcho: boolean) => void) | undefined;
  const ownHistory: Uint8Array[] = jsonOnly ? [initial] : [];
  const repairTargets: Uint8Array[] = [];
  let ages: Array<{update: Uint8Array; at: number}> = jsonOnly ? [{update: initial, at: Date.now()}] : [];
  const deleteProofCache = new Map<string, boolean>();
  const vectorProvesDelete = (entry: Commit, id: Y.ID): boolean => {
    const key = `${entry.id}:${id.client}:${id.clock}`;
    const cached = deleteProofCache.get(key);
    if (cached !== undefined) return cached;
    // All valid schedules omitting this deletion are subsets of these real
    // frames. If even their union cannot produce the delivered vector, that
    // vector proves the deletion travelled with a required struct.
    const peer = new Y.Doc(); Y.applyUpdate(peer, initial);
    for (const frameId of entry.frames) {
      const frame = frames[frameId];
      if (!Y.isDeleted(frame.deletions, id)) Y.applyUpdate(peer, frame.update);
    }
    const state = Y.snapshot(peer);
    const proof = Y.isDeleted(state.ds, id) || [...entry.state.sv].some(([client, clock]) => (state.sv.get(client) ?? 0) < clock);
    peer.destroy(); deleteProofCache.set(key, proof); return proof;
  };
  const coversChange = (change: Uint8Array) => {
    const vector = new Map(known.state.sv);
    if (vectorEvidence && vectorEvidence.id > known.id) for (const [client, clock] of vectorEvidence.state.sv) {
      // A bare vector has no page revision. Delivered contradictory content is
      // not disproved by the oracle's hidden knowledge of its sender's commit id.
      const contradicted = deliveries.some(message => message.kind === 'event'
        && (commits[message.commit].state.sv.get(client) ?? 0) < (message.held.sv.get(client) ?? 0)
        && (known.state.sv.get(client) ?? 0) < (message.held.sv.get(client) ?? 0));
      if (!contradicted) vector.set(client, Math.max(vector.get(client) ?? 0, clock));
    }
    const delta = Y.decodeUpdate(change);
    if (delta.structs.some(item => (vector.get(item.id.client) ?? 0) < item.id.clock + item.length)) return false;
    for (const [client, ranges] of delta.ds.clients) for (const {clock, len} of ranges) {
      for (let index = clock; index < clock + len; index++) {
        const id = Y.createID(client, index);
        if (!Y.isDeleted(known.state.ds, id) && !(vectorEvidence && vectorEvidence.id > known.id && vectorProvesDelete(vectorEvidence, id))) return false;
      }
    }
    return true;
  };
  const knownCovers = () => coversChange(Y.encodeStateAsUpdate(doc));
  const receive = (entry: Commit, kind: 'event' | 'response' | 'vector') => {
    deliveries.push({commit: entry.id, at: Date.now(), kind, order: ++order, held: Y.snapshot(doc)});
    if (kind === 'vector') { if (!vectorEvidence || entry.id > vectorEvidence.id) vectorEvidence = entry; }
    else if (entry.id >= known.id) known = entry;
    return order;
  };
  const refreshEvidence = () => { ages = ages.filter(item => !coversChange(item.update)); };
  const projectedInitial = await projectBlockPageSnapshot(doc, base);
  let lastJson = JSON.stringify(jsonOnly ? {...projectedInitial, blockdoc: {...projectedInitial.blockdoc as BlockDocSnapshot, update: undefined}} : projectedInitial);
  const puts: Put[] = [];
  const captures = new Map<Put, string>();
  const departures: Array<{id: number; at: number; order: number; outstanding: Put[]}> = [];
  const recordDeparture = () => departures.push({id: departures.length, at: Date.now(), order: ++order,
    outstanding: puts.filter(put => put.accepted === undefined && put.rejected === undefined)});
  const oracleErrors: Error[] = [];
  // Enumerate alternative linearizations of a completed own request and peer
  // requests inside its observable interval. Payloads and delivery times stay
  // fixed; only commit order varies. Applied replicas decide durable coverage.
  const ambiguousOrder = (): {window: number; alternative: number[]; pending: number[]} | undefined => {
    const interval = (entry: Commit): [number, number] => {
      const request = puts.find(item => item.commitId === entry.id);
      const receipts = deliveries.filter(item => item.commit === entry.id && item.kind !== 'vector');
      return [request ? request.at * 1e6 + request.startedOrder! : entry.at * 1e6,
        receipts.length ? Math.min(...receipts.map(item => item.at * 1e6 + item.order)) : Date.now() * 1e6 + order];
    };
    for (const request of [...puts].reverse()) {
      if (request.commitId === undefined || request.responseOrder === undefined) continue;
      let [lower, upper] = interval(commits[request.commitId]);
      let window: Commit[] = [];
      for (;;) {
        const overlapping = commits.filter(item => item.source !== 'initial' && deliveries.some(delivery => delivery.commit === item.id) && interval(item)[1] >= lower && interval(item)[0] <= upper);
        if (overlapping.length === window.length) break;
        window = overlapping;
        lower = Math.min(lower, ...window.map(item => interval(item)[0]));
        upper = Math.max(upper, ...window.map(item => interval(item)[1]));
      }
      if (window.length > 12) {
        const error = new Error(`C5 ambiguity window has ${window.length} commits (maximum 12); refusing factorial enumeration`);
        oracleErrors.push(error); throw error;
      }
      // A later, non-overlapping acknowledged request settles prior uncertainty.
      if (window.length < 2) continue;
      const later = commits.filter(item => !window.includes(item) && interval(item)[0] > upper);
      if (later.some(item => deliveries.some(message => message.commit === item.id && message.kind !== 'vector'))) continue;
      // A later vector-only write need not have committed yet: the same vector
      // may describe an earlier capture. A full response/event would settle it.
      const pendingLater = later.filter(item => item.source === 'peer');
      if (!window.some(item => item.id === server.id) && !pendingLater.includes(server)) continue;
      // Awareness carries no commit identity or delete set. A vector-only peer
      // write may still be pending in an indistinguishable execution, provided
      // the same vector can be explained by an earlier committed snapshot.
      if (window.every(item => covers(doc, item.update))) continue;
      const optional = window.filter(item => !deliveries.some(message => message.commit === item.id && message.kind !== 'vector'));
      const required = window.filter(item => !optional.includes(item));
      let explored = 0;
      const enumerate = (remaining: Commit[], chosen: Array<{entry: Commit; time: number}>, time: number): number[] | undefined => {
        if (++explored > 100000) {
          const error = new Error('C5 ambiguity enumeration exceeded 100000 prefixes');
          oracleErrors.push(error); throw error;
        }
        if (!remaining.length) {
          if (!chosen.length || covers(doc, chosen[chosen.length - 1].entry.update)) return undefined;
          const vectorsMatch = deliveries.filter(message => message.kind === 'vector').every(message => {
            const vector = commits[message.commit].vector;
            const at = message.at * 1e6 + message.order;
            return commits.some(item => !window.includes(item) && !pendingLater.includes(item) && item.at * 1e6 + item.order <= at && item.vector === vector)
              || chosen.some(item => item.time <= at && item.entry.vector === vector);
          });
          return vectorsMatch ? chosen.map(item => item.entry.id) : undefined;
        }
        for (const item of remaining) {
          const [start, end] = interval(item);
          const next = Math.max(time, start);
          if (next > end) continue;
          const witness = enumerate(remaining.filter(other => other !== item), [...chosen, {entry: item, time: next}], next);
          if (witness) return witness;
        }
        return undefined;
      };
      // Enumerate subsets of optional commits, then their possible orderings.
      const choose = (index: number, included: Commit[]): {alternative: number[]; pending: number[]} | undefined => {
        if (index === optional.length) {
          const alternative = enumerate([...required, ...included], [], lower);
          return alternative ? {alternative, pending: [...pendingLater, ...optional.filter(item => !included.includes(item))].map(item => item.id)} : undefined;
        }
        return choose(index + 1, included) ?? choose(index + 1, [...included, optional[index]]);
      };
      const witness = choose(0, []);
      if (witness) return {window: request.commitId, ...witness};
    }
    return undefined;
  };
  const hiddenPayload = (): {window: number; alternative: number[]; omitted: number[]} | undefined => {
    if (server.source !== 'peer' || deliveries.some(message => message.commit === server.id && message.kind !== 'vector')) return undefined;
    // Replay real frames, never invent or edit a peer body. Omitting all frames
    // deleting one required item is a real partial-delivery schedule. Preserve
    // the exact vector bytes; only the undelivered delete set may differ.
    for (const [client, ranges] of Y.snapshot(doc).ds.clients) for (const range of ranges) {
      for (let clock = range.clock; clock < range.clock + range.len; clock++) {
        const omitted = server.frames.filter(id => Y.isDeleted(frames[id].deletions, Y.createID(client, clock)));
        if (!omitted.length) continue;
        const peer = new Y.Doc(); Y.applyUpdate(peer, initial);
        const delivered = server.frames.filter(id => !omitted.includes(id));
        for (const id of delivered) Y.applyUpdate(peer, frames[id].update);
        const vector = b64(Y.encodeStateVector(peer));
        const differs = vector === server.vector && !covers(doc, Y.encodeStateAsUpdate(peer));
        peer.destroy();
        if (differs) return {window: server.id, alternative: delivered, omitted};
      }
    }
    return undefined;
  };
  let latency = 0;
  let responseDelay = 0;
  let echoDelay: number | null = 0;
  let peerDelay: number | null = 0;
  const events = new Set<ReturnType<typeof setTimeout>>();
  const deliver = (entry: Commit, delay: number | null, relevant = () => true) => {
    if (delay == null) return;
    if (!config.asyncEvents && delay === 0) { if (!disconnected && relevant()) observe(entry.update, entry.id); return; }
    const timer = setTimeout(() => { events.delete(timer); if (!disconnected && relevant()) observe(entry.update, entry.id); }, delay);
    events.add(timer);
  };
  let trashed = false;
  let rejectUntil = 0;
  let rejectNext = false;
  let gate: Promise<void> | undefined;
  let active = 0;
  let pending = false;
  let disconnected = false;
  const options: ConnectSaverOptions & {initialSnapshot: Uint8Array | null} = {
    canWrite: config.canWrite ?? true,
    initialSnapshot: seeded ? initial : jsonOnly ? kind === 'bad-update' ? new Uint8Array([255]) : null : initial,
    onPending() { pending = true; },
    onPersisted() { pending = false; },
    async save(options) {
      const projected = await projectBlockPageSnapshot(doc, base);
      const capture = bytes(projected);
      options?.onCaptured?.(capture);
      const json = JSON.stringify(projected);
      if (!options?.repair && json === lastJson) return;
      const put: Put = {at: Date.now(), repair: options?.repair ?? false, covered: knownCovers() && covers(doc, server.update), startedOrder: ++order};
      const departure = departures[departures.length - 1];
      if (departure?.at === put.at && departure.order < put.startedOrder! && departure.outstanding.some(request => captures.get(request) === json)) {
        put.departureDuplicate = departure.id;
      }
      captures.set(put, json);
      if (put.covered && put.departureDuplicate === undefined) {
        const ambiguous = ambiguousOrder();
        put.ambiguousWindow = ambiguous?.window; put.alternative = ambiguous?.alternative; put.pendingAlternative = ambiguous?.pending;
        if (ambiguous) put.ambiguityClass = 'commit-order';
        else {
          const hidden = hiddenPayload();
          if (hidden) { put.ambiguousWindow = hidden.window; put.ambiguityClass = 'hidden-payload'; put.omittedFrames = hidden.omitted; }
        }
      }
      puts.push(put);
      const rejectedRequest = rejectNext; rejectNext = false;
      active++;
      try {
        if (gate) await gate;
        if (latency) await new Promise<void>(resolve => setTimeout(resolve, latency));
        if (trashed) { put.rejected = Date.now(); throw new PageTrashedError(); }
        if (rejectedRequest || Date.now() < rejectUntil) { put.rejected = Date.now(); throw new Error('offline'); }
        const entry = commit(capture, 'own'); server = entry;
        put.committed = Date.now(); put.commitId = entry.id;
        if (selfEcho) deliver(entry, echoDelay, () => !config.asyncEvents || put.accepted === undefined);
        if (responseDelay) await new Promise<void>(resolve => setTimeout(resolve, responseDelay));
        put.responseOrder = receive(entry, 'response');
        watermark = entry.stamp;
        refreshEvidence();
        put.accepted = Date.now();
        lastJson = json;
      } finally { active--; }
    },
  };
  const onChange = (update: Uint8Array, origin: unknown) => {
    frames.push({id: frames.length, at: Date.now(), update, deletions: Y.decodeUpdate(update).ds});
    if (origin === 'server') return;
    ages.push({update, at: Date.now()});
    if (origin === 'local' || origin == null || origin === history) ownHistory.push(update);
    refreshEvidence();
  };
  doc.on('update', onChange);
  let connection = connect(doc, config.initiallySolo ? null : awareness, options);
  function observe(snapshot: Uint8Array, id?: number) {
    const entry = id === undefined ? [...commits].reverse().find(item => item.update === snapshot) ?? commit(snapshot, 'peer') : commits[id];
    if (config.updatedAt && entry.stamp <= watermark) return;
    watermark = entry.stamp;
    receive(entry, 'event');
    // Identify echo by the delivered commit identity, never the saver capture.
    const delivered = deliveries[deliveries.length - 1];
    const echo = commits[delivered.commit].source === 'own';
    if (!echo && !covers(doc, snapshot)) repairTargets.push(Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(doc, snapshot, 'server');
    connection.observeServerSnapshot?.(snapshot);
    ages.push({update: Y.encodeStateAsUpdate(doc), at: Date.now()});
    refreshEvidence(); onObservation?.(echo);
  }
  function confirm(id = server.id) {
    if (!nonSaver) return;
    const entry = commits[id];
    receive(entry, 'vector'); refreshEvidence();
    const saved = b64(Y.encodeStateVector(entry.state.sv));
    awareness.getStates().set(0, {canWrite: true, saved});
    awareness.emit('change', [{added: [], updated: [0], removed: []}, 'test']);
  }
  return {
    doc, text, awareness, history, initial, puts, commits, deliveries, oracleErrors,
    get connection() { return connection; },
    rebind(canWrite = options.canWrite) { connection.disconnect(); options.canWrite = canWrite; connection = connect(doc, awareness, options); },
    get durable() { return server.update; },
    get covered() { return knownCovers(); },
    set onObservation(callback: (ownEcho: boolean) => void) { onObservation = callback; },
    get unobservedOverwrite() { return server.source === 'peer' && !deliveries.some(item => item.commit === server.id && item.kind === 'event'); },
    get mustFlush() { refreshEvidence(); return !nonSaver || ownHistory.some(update => !coversChange(update)) || ages.some(item => Date.now() - item.at >= 8000); },
    get liveObligation() { return !nonSaver || ownHistory.some(update => !coversChange(update)) || repairTargets.some(update => !coversChange(update)) || ages.some(item => Date.now() - item.at >= 8000); },
    get active() { return active; }, get pending() { return pending; },
    set latency(ms: number) { latency = ms; },
    set responseDelay(ms: number) { responseDelay = ms; },
    set echoDelay(ms: number | null) { echoDelay = ms; },
    set peerDelay(ms: number | null) { peerDelay = ms; },
    set trashed(value: boolean) { trashed = value; },
    set rejectNext(value: boolean) { rejectNext = value; },
    set rejectUntil(at: number) { rejectUntil = at; },
    get rejectUntil() { return rejectUntil; },
    set gate(promise: Promise<void> | undefined) { gate = promise; },
    tick: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    observe, confirm,
    overwrite(snapshot = initial, stamp?: number) { server = commit(snapshot, 'peer', stamp); deliver(server, peerDelay); },
    peerCommit() { server = commit(Y.encodeStateAsUpdate(doc), 'peer'); confirm(); deliver(server, peerDelay); },
    peerSnapshot(snapshot: Uint8Array) { server = commit(snapshot, 'peer'); confirm(); },
    loseFirstFrame() {
      const peer = new Y.Doc(); Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
      const frames: Uint8Array[] = [];
      const capture = (update: Uint8Array) => frames.push(update);
      doc.on('update', capture);
      doc.transact(() => text.insert(text.length, ' lost'), 'local');
      doc.transact(() => text.insert(text.length, ' pending'), 'local');
      doc.off('update', capture);
      Y.applyUpdate(peer, frames[1]);
      server = commit(Y.encodeStateAsUpdate(peer), 'peer'); deliver(server, peerDelay); peer.destroy();
    },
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
    disconnect() { if (!disconnected) recordDeparture(); disconnected = true; connection.disconnect(); },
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

export type AcceptanceStats = {puts: number; ambiguous: number; hiddenPayload: number; departureDuplicates: number; unobserved: number};
export type Violation = {seed: number; role: string; property: 'P1' | 'P2' | 'P4' | 'unobserved'; at: number; detail: string};
export async function randomSession(connect: Connector, seed: number, nonSaver: boolean, confirming: boolean, transport = false, stats?: AcceptanceStats) {
  vi.setSystemTime(0);
  const random = rng(seed);
  const jsonOnly = transport && seed % 2 === 0;
  const loadKind: LoadKind = jsonOnly ? 'json' : transport
    ? (['binary', 'legacy', 'null', 'empty', 'bad-base64', 'bad-update'] as const)[((seed - 1) / 2) % 6] : 'binary';
  const h = await harness(connect, nonSaver, seed % 2 === 0, {jsonOnly, loadKind, initiallySolo: jsonOnly, asyncEvents: transport, updatedAt: transport});
  if (transport) {
    h.responseDelay = random(3001);
    h.echoDelay = seed % 3 === 0 ? null : random(3001);
    h.peerDelay = seed % 5 === 0 ? null : random(3001);
  }
  h.latency = random(3001);
  h.rejectUntil = random(45001);
  if (jsonOnly) { await h.tick(200); h.rebind(); await h.tick(0); }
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
    if (h.covered || !h.liveObligation) { due = undefined; ownUnsaved = false; }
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
    const op = random(transport ? 11 : 10);
    const before = Y.encodeStateAsUpdate(h.doc);
    if (op === 0) h.edit();
    if (op === 1) h.delete();
    if (op === 2) h.replace();
    if (op === 3) h.history.undo();
    if (op === 4) h.history.redo();
    if (op === 5) h.awareness.setLocalStateField('cursor', {anchor: i});
    if (op === 6) { if (confirming) h.peerCommit(); else h.confirm(); }
    if (op === 7) h.relay();
    if (op === 8) h.overwrite(h.initial, transport && seed % 7 === 0 ? Date.now() - 100000 : undefined);
    if (op === 10) h.loseFirstFrame();
    if (op === 9) {
      h.latency = random(3001);
      if (transport && i % 3 === 0) h.rebind();
    }
    if ((((op <= 4 || op === 10 || (op === 7 && due !== undefined)) && !sameState(h.doc, before)) || (op === 8 && !transport)) && !h.covered) {
      if (op <= 4 || op === 10) ownUnsaved = true;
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
  if (transport && seed % 4 < 2) {
    await h.tick(60000);
    if (h.liveObligation && !sameState(h.doc, h.durable)) issue(h.unobservedOverwrite ? 'unobserved' : 'P1', 'live holder not durable at edit-free quiescence');
    const settled = h.puts.length;
    await h.tick(60000);
    if (h.puts.length !== settled || h.active) issue('P4', 'live holder did not quiesce');
  }
  const mustFlush = h.mustFlush;
  const departedAt = Date.now();
  h.disconnect();
  await h.tick(10000);
  if (h.puts.some(put => put.at > departedAt)) issue('P1', 'request started after departure');
  if (mustFlush && !sameState(h.doc, h.durable)) issue(h.unobservedOverwrite ? 'unobserved' : 'P1', 'persisted-only reload differs after successful flush opportunity');

  const settledPuts = h.puts.length;
  await h.tick(60000);
  if (h.puts.length !== settledPuts || h.active) issue('P4', 'not quiescent after departure');
  const duplicateDepartures = new Set<number>();
  for (const put of h.puts.filter(item => item.departureDuplicate !== undefined)) {
    if (duplicateDepartures.has(put.departureDuplicate!)) issue('P4', 'second duplicate at the same departure');
    duplicateDepartures.add(put.departureDuplicate!);
    if (stats) stats.departureDuplicates++;
  }
  const repairedWindows = new Set<number>();
  for (const put of h.puts.filter(item => item.covered && item.departureDuplicate === undefined)) {
    if (put.ambiguousWindow === undefined || repairedWindows.has(put.ambiguousWindow)) issue('P4', `covered PUT at ${put.at}, ambiguous window=${put.ambiguousWindow ?? 'none'}`);
    else { repairedWindows.add(put.ambiguousWindow); if (stats) { if (put.ambiguityClass === 'hidden-payload') stats.hiddenPayload++; else stats.ambiguous++; } }
  }
  if (stats) { stats.puts += h.puts.length; stats.unobserved += violations.filter(item => item.property === 'unobserved').length; }
  h.destroy();
  if (h.oracleErrors.length) throw h.oracleErrors[0];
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

export const loadKinds: LoadKind[] = ['binary', 'json', 'legacy', 'null', 'empty', 'bad-base64', 'bad-update'];
export const loadCases = loadKinds.flatMap(kind => [false, true].flatMap(nonSaver => (['writer', 'grant', 'viewer'] as const).map(access => ({kind, nonSaver, access}))));
export async function loadOutcome(connect: Connector, scenario: typeof loadCases[number]) {
  vi.setSystemTime(0);
  const h = await harness(connect, scenario.nonSaver, false, {loadKind: scenario.kind, canWrite: scenario.access === 'writer'});
  await h.tick(200); h.rebind(scenario.access !== 'viewer'); await h.tick(800); h.rebind();
  await h.tick(9000); h.disconnect(); await h.tick(0);
  const puts = h.puts.map(put => put.at); h.destroy(); return puts;
}
export async function rebindOutcome(connect: Connector, scenario: 'debounce' | 'reject' | 'overlap' | 'early' | 'binary') {
  vi.setSystemTime(0);
  const h = await harness(connect, false, false, {jsonOnly: scenario !== 'binary'});
  if (scenario === 'binary') {
    h.responseDelay = 2000;
    await h.tick(1000); h.edit(); await h.tick(1000); h.rebind(); await h.tick(300); h.edit();
    await h.tick(6000);
    const puts = h.puts.map(put => put.at); h.disconnect(); await h.tick(3000); h.destroy(); return puts;
  }
  h.responseDelay = scenario === 'debounce' || scenario === 'early' ? 1570 : scenario === 'overlap' ? 2000 : 0;
  if (scenario === 'reject') h.rejectUntil = 1000;
  await h.tick(200); h.rebind();
  if (scenario === 'debounce' || scenario === 'early') { await h.tick(scenario === 'early' ? 200 : 1189); h.edit(); }
  if (scenario === 'overlap') { await h.tick(200); h.rebind(); await h.tick(200); h.rebind(); }
  await h.tick(5000);
  const puts = h.puts.map(put => put.at); h.disconnect(); await h.tick(3000); h.destroy(); return puts;
}
