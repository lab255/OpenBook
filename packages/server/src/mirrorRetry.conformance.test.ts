import {mkdir, mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, expect, test, vi} from 'vitest';
import {BookMirror, WriteBudgetError} from './mirror';
import {latch, mirrorInternals} from './testUtils/mirrorDrain';

// Exercise the real drain, timer, budget and atomic file writer, with only the
// renderer replaced. No DB timer or platform permission behavior affects order.
async function harness(run: (f: ReturnType<typeof setup>) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'mirror-retry-'));
  const f = setup(dir);
  try {await run(f);} finally {
    f.internal.teardown();
    await rm(dir, {recursive: true, force: true});
  }
}
function setup(dir: string) {
  const logs: string[] = [];
  const mirror = Reflect.construct(BookMirror, [{dir, store: {}, watch: false,
    writeDebounceMs: 150, log: (line: string) => logs.push(line)}]) as BookMirror;
  const internal = mirrorInternals(mirror) as ReturnType<typeof mirrorInternals> & {
    budget: {writes: number | null; bytes: number | null; copies: null; intervalMs: number; copyWindowMs: number};
    window: {start: number; writes: number; bytes: number};
    flushing: Promise<void> | null;
  };
  internal.budget = {writes: 40, bytes: null, copies: null, intervalMs: 60_000, copyWindowMs: 60_000};
  internal.writePageFile = id => internal.atomicWrite(join(dir, id), id);
  return {dir, mirror, internal, logs};
}
afterEach(() => vi.useRealTimers());

test('F1 permanent failure backs off, does not rewrite journal or starve Y, enqueue resets delay', () => harness(async f => {
  vi.useFakeTimers();
  let attempts = 0;
  f.internal.writePageFile = async id => {
    if (id === 'X') {
      attempts++;
      // Real atomic write fails after the budget check (ENOENT).
      await f.internal.atomicWrite(join(f.dir, 'absent', 'X'), 'X');
    } else await f.internal.atomicWrite(join(f.dir, id), id);
  };
  f.mirror.enqueueWrite('X');
  await f.internal.statePersist;
  const writes = f.mirror.metrics().writeCount;
  for (let tick = 0; tick < 40; tick++) {
    await vi.advanceTimersByTimeAsync(100);
    await f.internal.flushing;
  }
  expect(attempts).toBeLessThanOrEqual(5);
  for (let tick = 0; tick < 120; tick++) {
    await vi.advanceTimersByTimeAsync(1000);
    await f.internal.flushing;
  }
  // Retry remains live at the 30-second cap, without interval-rate churn.
  expect(attempts).toBeGreaterThanOrEqual(9);
  expect(attempts).toBeLessThanOrEqual(12);
  expect(f.mirror.metrics().writeCount).toBe(writes);
  expect(f.logs.filter(line => line.includes('failed to write X'))).toHaveLength(1);
  f.mirror.enqueueWrite('Y');
  await expect(f.mirror.flush()).resolves.toBeUndefined();
  expect(await readFile(join(f.dir, 'Y'), 'utf8')).toBe('Y');
  const before = attempts;
  f.mirror.enqueueWrite('X');
  await vi.advanceTimersByTimeAsync(150);
  await f.internal.flushing;
  expect(attempts).toBe(before + 1);
}), 30_000);

test('F2 oversized X cannot poison Y across rolled byte windows', () => harness(async f => {
  vi.useFakeTimers();
  f.internal.budget.bytes = 2000;
  f.internal.writePageFile = id => f.internal.atomicWrite(join(f.dir, id), id === 'X' ? 'x'.repeat(3000) : 'Y');
  f.mirror.enqueueWrite('X');
  f.mirror.enqueueWrite('Y');
  await f.internal.statePersist;
  await expect(f.mirror.flush()).rejects.toBeInstanceOf(WriteBudgetError);
  expect(await readFile(join(f.dir, 'Y'), 'utf8')).toBe('Y');
  expect(f.internal.pending.has('X')).toBe(true);
  for (let window = 0; window < 6; window++) {
    vi.setSystemTime(Date.now() + 60_001);
    f.mirror.enqueueWrite('Y');
    await expect(f.mirror.flush()).rejects.toBeInstanceOf(WriteBudgetError);
    expect(f.internal.pending.has('Y')).toBe(false);
  }
}), 30_000);

test('F3 close retries an earlier failure after joining the flight', () => harness(async f => {
  const entered = latch();
  const release = latch();
  let fail = true;
  f.internal.writePageFile = async id => {
    if (id === 'X' && fail) throw new Error('transient');
    if (id === 'Y') {
      entered.release();
      await release.promise;
    }
    await f.internal.atomicWrite(join(f.dir, id), id);
  };
  f.mirror.enqueueWrite('X');
  f.mirror.enqueueWrite('Y');
  const flight = f.mirror.flush();
  await entered.promise;
  fail = false;
  const closing = f.mirror.close();
  release.release();
  await Promise.all([flight, closing]);
  expect(await readFile(join(f.dir, 'X'), 'utf8')).toBe('X');
  expect(f.internal.pending.size).toBe(0);
}), 30_000);

test('F4 budget failure retries after window rolls without another enqueue', () => harness(async f => {
  vi.useFakeTimers();
  f.mirror.enqueueWrite('X');
  await f.internal.statePersist;
  f.internal.window = {start: Date.now(), writes: 40, bytes: 0};
  await expect(f.mirror.flush()).rejects.toBeInstanceOf(WriteBudgetError);
  await vi.advanceTimersByTimeAsync(60_001);
  await f.internal.flushing;
  expect(await readFile(join(f.dir, 'X'), 'utf8')).toBe('X');
  expect(f.internal.pending.size).toBe(0);
}), 30_000);

// Seeded schedules use the real file writer/drain, with an injected canonical
// reader instead of a DB. Persisted DB+renderer/reboot legs live in mirrorDrain.
// The baseline method body is extracted verbatim by git show, not reimplemented.
test('seeded differential: failures clear before mid-flight close, zero head pre-boot violations', async () => {
  const {legacyDrain} = await import('./testUtils/mirrorDrain');
  let mainViolations = 0;
  let headViolations = 0;
  for (let seed = 1; seed <= 256; seed++) {
    for (const legacy of [true, false]) {
      await harness(async f => {
        f.internal.budget.writes = null;
        if (legacy) f.internal.drain = legacyDrain.bind(f.internal);
        let random = seed;
        const next = () => {
          random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
          return random;
        };
        const failX = next() % 3 !== 0;
        const captureFirst = next() % 2 === 0;
        const replacements = 1 + next() % 5;
        const deleteZ = next() % 3 === 0;
        const canonical = new Map([['X', 'X0'], ['Y', 'Y0'], ['Z', 'Z0']]);
        const entered = latch();
        const release = latch();
        let failures = failX;
        let firstY = true;
        f.internal.writePageFile = async id => {
          if (id === 'X' && failures) throw new Error('seeded I/O failure');
          let value = canonical.get(id)!;
          if (id === 'Y' && firstY) {
            firstY = false;
            entered.release();
            await release.promise;
            if (!captureFirst) value = canonical.get(id)!;
          }
          await f.internal.atomicWrite(join(f.dir, id), value);
        };
        f.internal.deletePageFile = id => rm(join(f.dir, id), {force: true});
        for (const id of canonical.keys()) f.mirror.enqueueWrite(id);
        const flight = f.mirror.flush();
        await entered.promise;
        for (let write = 0; write < replacements; write++) {
          canonical.set('Y', `Y${write + 1}`);
          f.mirror.enqueueWrite('Y');
        }
        if (deleteZ) {
          canonical.delete('Z');
          f.mirror.enqueueDelete('Z');
        }
        failures = false;
        const closing = f.mirror.close();
        release.release();
        await Promise.all([flight, closing]);
        let violations = 0;
        for (const id of ['X', 'Y', 'Z']) {
          const disk = await readFile(join(f.dir, id), 'utf8').catch(() => undefined);
          if (disk !== canonical.get(id)) violations++;
        }
        if (legacy) mainViolations += violations;
        else {
          headViolations += violations;
          expect(violations, `seed=${seed}`).toBe(0);
        }
      });
    }
  }
  expect(mainViolations).toBeGreaterThan(0);
  expect(headViolations).toBe(0);
  console.log(`mirror differential: 256 seeds per drain; main=${mainViolations}, head=${headViolations} pre-boot violations`);
}, 120_000);

test('D2 successful temp writes remain charged after real rename failure', () => harness(async f => {
  const target = join(f.dir, 'X');
  await mkdir(target); // A directory squats the target: real rename EISDIR.
  f.internal.budget.writes = null;
  f.internal.budget.bytes = 300_000;
  let renameFailures = 0;
  let budgetFailures = 0;
  const atomic = f.internal.atomicWrite.bind(f.internal);
  f.internal.atomicWrite = async (path, content) => {
    try {await atomic(path, content);} catch (error) {
      if (path === target) {
        if (error instanceof WriteBudgetError) budgetFailures++;
        else {
          expect(error).toMatchObject({code: 'EISDIR'});
          renameFailures++;
        }
      }
      throw error;
    }
  };
  f.internal.writePageFile = id => f.internal.atomicWrite(join(f.dir, id), 'x'.repeat(100_000));
  for (let save = 0; save < 30; save++) {
    f.mirror.enqueueWrite('X');
    await f.internal.statePersist;
    try {await f.mirror.flush();} catch (error) {
      expect(error).toBeInstanceOf(WriteBudgetError);
    }
    expect((await readdir(f.dir)).filter(name => name.endsWith('.tmp'))).toEqual([]);
  }
  expect(renameFailures).toBe(2);
  expect(budgetFailures).toBe(28);
  expect(f.internal.window.bytes).toBeGreaterThanOrEqual(200_000);
  expect(f.internal.window.bytes).toBeLessThanOrEqual(300_000);
  expect(f.internal.pending.has('X')).toBe(true);
  await rm(target, {recursive: true});
  await expect(f.mirror.flush()).rejects.toBeInstanceOf(WriteBudgetError);
  // Remove the obstacle, roll the real budget window, and read persisted bytes.
  f.internal.window.start -= 60_001;
  await f.mirror.flush();
  expect(await readFile(target, 'utf8')).toBe('x'.repeat(100_000));
  expect(f.internal.pending.size).toBe(0);
}), 30_000);
