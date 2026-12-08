import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect, test} from 'vitest';
import {BookMirror} from './mirror';
import {PgliteDb} from './db';
import {PageStore} from './store';
import {drainActions, drainRace, drainSnapshot, failureRace, joinBudgetRace, legacyDrain, mirrorInternals, type RaceFixture} from './testUtils/mirrorDrain';

async function fixture(run: (f: RaceFixture) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'mirror-drain-'));
  let db = await PgliteDb.create(join(dir, 'db'));
  let store = new PageStore(db);
  await store.migrate();
  try {
    await run({store, writer: new PageStore(db), dir: join(dir, 'book'), reload: async () => {
      await store.close();
      db = await PgliteDb.create(join(dir, 'db'));
      store = new PageStore(db);
      return store;
    }});
  } finally {
    await store.close();
    await rm(dir, {recursive: true, force: true});
  }
}
for (const writerFirst of [false, true]) {
  for (const action of drainActions) {
    test(`M3-drain ${action}, three re-enqueues, writerFirst=${writerFirst}, persisted boot`, () =>
      fixture(f => drainRace(f, {writerFirst, action})), 60_000);
  }
  for (const shutdown of [false, true]) {
    test(`M3-drain failed write retained, shutdown=${shutdown}, writerFirst=${writerFirst}`, () =>
      fixture(f => failureRace(f, {writerFirst, shutdown})), 60_000);
  }
  test(`F3 final shutdown retry succeeds before boot, writerFirst=${writerFirst}`, () =>
    fixture(f => failureRace(f, {writerFirst, shutdown: true, recoverOnClose: true})), 60_000);
  test(`M3 differential: main loses only the in-flight order, writerFirst=${writerFirst}`, () =>
    fixture(f => drainRace(f, {writerFirst, action: 'write', legacy: true})), 60_000);
}

for (const legacy of [false, true]) {
  test(`ordinary write amplification equals main, legacy=${legacy}`, () => fixture(async f => {
    const page = await f.store.upsertPage({name: 'Counts', data: drainSnapshot('base')});
    const mirror = await BookMirror.create({store: f.store, dir: f.dir, watch: false, writeDebounceMs: 60_000});
    const internal = mirrorInternals(mirror);
    if (legacy) internal.drain = legacyDrain.bind(internal);
    try {
      const start = mirror.metrics().writeCount;
      for (let save = 0; save < 50; save++) {
        await f.writer.upsertPage({id: page.id, name: 'Counts', data: drainSnapshot(`save-${save}`)});
        mirror.enqueueWrite(page.id);
        await mirror.flush();
      }
      expect(mirror.metrics().writeCount - start).toBe(150);
      const saved = mirror.metrics().writeCount;
      for (let flush = 0; flush < 10; flush++) {
        mirror.enqueueWrite(page.id);
        await mirror.flush();
      }
      expect(mirror.metrics().writeCount - saved).toBe(20);
      await mirror.close();
      const persisted = await f.reload();
      expect(JSON.stringify((await persisted.getPage(page.id))!.data)).toContain('save-49');
      const boot = await BookMirror.create({store: persisted, dir: f.dir, watch: false});
      await boot.close();
    } finally {
      if (!internal.closed) await mirror.close();
    }
  }), 60_000);
}

for (const explicitFirst of [false, true]) {
  test(`D1 explicit flush exposes backed-off budget failure, explicitFirst=${explicitFirst}`, () =>
    fixture(f => joinBudgetRace(f, {explicitFirst})), 60_000);
}
