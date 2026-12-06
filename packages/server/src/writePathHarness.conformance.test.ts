import {expect, test} from 'vitest';
import type {Db} from './db';
import {WritePathRace} from './testUtils/writePathRace';

const fakeDb: Db = {
  query: async () => [],
  begin: fn => fn(fakeDb),
  close: async () => {},
};

test('write-path barrier times out with diagnostics and releases its cohort', async () => {
  const faults: unknown[] = [];
  const race = new WritePathRace(faults, 10);
  await expect(race.wait('missing reader')).rejects.toThrow('rendezvous \'missing reader\' timed out');
  expect(faults).toHaveLength(1);
  await race.wait('already cancelled');
});

test('a FOR UPDATE fix cancels paused readers before taking the lock and reaches the defect assertion', async () => {
  const faults: unknown[] = [];
  const race = new WritePathRace(faults, 100);
  const reader = race.wrap(fakeDb, {
    actor: 'reader',
    matches: /^SELECT data FROM pages WHERE id = \$1\b/i,
    pause: () => race.wait('peer'),
  });
  const paused = reader.query('SELECT data FROM pages WHERE id = $1');
  const fixed = race.wrap(fakeDb, {
    actor: 'fixed',
    matches: /^SELECT data FROM pages WHERE id = \$1\b/i,
    pause: () => race.wait('unreachable'),
  });
  await fixed.query('SELECT data FROM pages WHERE id = $1 FOR UPDATE');
  await paused;
  expect(race.matched).toEqual(new Set(['reader', 'fixed']));
  expect(race.lockingReads).toHaveLength(1);
  expect(faults).toEqual([]);
  expect(() => expect(false, 'W8 fixed? Remove the registry row.').toBe(true)).toThrow('W8 fixed?');
});
