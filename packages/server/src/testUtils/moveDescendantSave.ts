import {expect} from 'vitest';
import {emptyPageSnapshot} from '@book.dev/sdk';
import type {Db} from '../dbCore';
import {PageStore} from '../store';
import {createBarrier, withQueryBarrier} from './concurrency';

async function until(check: () => Promise<boolean>, label: string) {
  const end = Date.now() + 10000;
  while (!await check()) {if (Date.now() > end) throw new Error(label); await new Promise(r => setTimeout(r, 10));}
}
const pid = async (db: Db) => (await db.query<{pid: number}>('SELECT pg_backend_pid() AS pid'))[0].pid;
const release = (barrier: ReturnType<typeof createBarrier>) => {while (barrier.arrived < barrier.parties) void barrier.arriveAndWait();};

export async function descendantSaveRace(db: Db, peers: Db[], saveFirst: boolean): Promise<void> {
  const setup = new PageStore(db);
  const root = await setup.upsertPage({data: emptyPageSnapshot()}), destination = await setup.upsertPage({data: emptyPageSnapshot()});
  const child = await setup.upsertPage({parentId: root.id, data: emptyPageSnapshot()});
  const pids = await Promise.all(peers.map(pid)), barrier = createBarrier(2), faults: unknown[] = [];
  let held = false;
  const stores = peers.map((inner, i) => new PageStore(withQueryBarrier(inner, {
    barrier, harnessFaults: faults, rendezvous: 'after-query', rendezvousTimeoutMs: 15000,
    matches: sql => {
      if (held || i !== (saveFirst ? 1 : 0)) return false;
      if (!(saveFirst ? sql.startsWith('INSERT INTO page_versions') : sql.includes('SELECT id FROM subtree WHERE id = $2'))) return false;
      held = true; return true;
    },
  })));
  const move = () => stores[0].movePage(root.id, destination.id, []);
  const save = () => stores[1].upsertPage({id: child.id, name: 'saved descendant', data: emptyPageSnapshot()});
  const pending: Array<Promise<unknown>> = [saveFirst ? save() : move()];
  try {
    await until(async () => barrier.arrived === 1, 'first writer must hold its ancestor/source lock');
    pending.push(saveFirst ? move() : save());
    const waiter = saveFirst ? 0 : 1, holder = 1 - waiter;
    await until(async () => (await db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [pids[waiter]]))[0].blockers.includes(pids[holder]), 'descendant save and move must contend');
    // An unrelated page remains writable while the subtree operation waits.
    expect((await setup.upsertPage({data: emptyPageSnapshot(), name: 'unrelated'})).name).toBe('unrelated');
  } finally {release(barrier); await Promise.allSettled(pending);}
  await Promise.all(pending);
  expect(faults).toEqual([]);
  const fresh = new PageStore(db);
  expect((await fresh.getPage(root.id))?.parentId).toBe(destination.id);
  expect((await fresh.getPage(child.id))?.name).toBe('saved descendant');
}

export async function moveUnderDescendantLoad(db: Db, peers: Db[]): Promise<void> {
  const setup = new PageStore(db), root = await setup.upsertPage({data: emptyPageSnapshot()}), destination = await setup.upsertPage({data: emptyPageSnapshot()});
  const children = await db.query<{id: string}>('INSERT INTO pages (id, parent_id, data) SELECT gen_random_uuid(), $1, $2::jsonb FROM generate_series(1, 1000) RETURNING id', [root.id, JSON.stringify(emptyPageSnapshot())]);
  const [moving, ...saving] = peers, movePid = await pid(moving), savePids = await Promise.all(saving.map(pid));
  const barrier = createBarrier(saving.length + 1), faults: unknown[] = [];
  let running = true, saved = 0;
  const writers = saving.map((inner, i) => {
    let held = false;
    const store = new PageStore(withQueryBarrier(inner, {barrier, harnessFaults: faults, rendezvous: 'after-query', rendezvousTimeoutMs: 15000,
      matches: sql => {if (held || !sql.startsWith('INSERT INTO page_versions')) return false; held = true; return true;},
    }));
    return (async () => {
      while (running) {
        await store.upsertPage({id: children[i].id, name: `save-${saved++}`, data: emptyPageSnapshot()});
      }
    })();
  });
  let move: ReturnType<PageStore['movePage']> | undefined;
  const started = performance.now();
  let queuedAt = started, releasedAt = started;
  try {
    await until(async () => barrier.arrived === saving.length, 'all descendant saves hold ancestor KEY SHARE');
    queuedAt = performance.now();
    move = new PageStore(moving).movePage(root.id, destination.id, []);
    await until(async () => (await db.query<{blockers: number[]}>('SELECT pg_blocking_pids($1) AS blockers', [movePid]))[0].blockers.some(id => savePids.includes(id)), 'move queues behind active descendant saves');
    releasedAt = performance.now(); release(barrier);
    // Writers keep submitting until the move completes; no sleep gives it a
    // privileged quiet period. The observation window is diagnostic, not a
    // latency gate: if it expires, stop the load, drain, and report that fact.
    let timer: ReturnType<typeof setTimeout> | undefined;
    let completedUnderLoad = false;
    try {
      completedUnderLoad = await Promise.race([move.then(() => true), new Promise<boolean>(resolve => {timer = setTimeout(() => resolve(false), 10000);})]);
    } finally {if (timer) clearTimeout(timer);}
    console.info('MOVE DESCENDANT LOAD', JSON.stringify({descendants: 1000, writers: saving.length, savesStarted: saved,
      totalMoveMs: performance.now() - queuedAt, afterReleaseMs: performance.now() - releasedAt, completedWhileWritersActive: completedUnderLoad}));
  } finally {running = false; release(barrier); await Promise.allSettled([...writers, ...(move ? [move] : [])]);}
  await Promise.all(writers); await move;
  expect(faults).toEqual([]);
  expect((await new PageStore(db).getPage(root.id))?.parentId).toBe(destination.id);
  expect(await setup.dependentPageIds(root.id)).toHaveLength(1001);
}
