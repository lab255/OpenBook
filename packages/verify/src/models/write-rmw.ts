import type {Model} from '../explore';

export type RmwKind = 'stamp' | 'checkpoint' | 'restore' | 'coalesce';
interface State {
  phase: ('ready' | 'read' | 'done')[];
  read: number[];
  value: number;
  author: number;
  first: number;
  versions: number;
  captured: boolean[];
  trash: number[];
}
/** Hypothesis restatements, not independent implementation evidence.
 * The concurrent Postgres tests carry the evidence for stamp/checkpoint/coalesce.
 * READ COMMITTED snapshots, two writers, one page (restore: root + two descendants).
 * Coalesce 'read' represents the INSERT SELECT's statement snapshot and 'write'
 * its committed version row. The locked variant is a counterexample probe,
 * not a proposed production fix. Restore is different: its UPDATE re-reads the
 * current root timestamp, so the earlier unlocked guard does not select a stale
 * batch. The staleRestore mutation instead selects descendants by the old read.
 */
export function rmwModel({kind, locked = false, staleRestore = false}: {
  kind: RmwKind;
  locked?: boolean;
  staleRestore?: boolean;
}): Model<State> {
  return {
    name: `rmw(${kind},locked=${locked},staleRestore=${staleRestore})`,
    init: () => [{
      phase: ['ready', 'ready'],
      read: [-1, -1],
      value: 0,
      author: 0,
      first: -1,
      versions: 0,
      captured: [false, false],
      trash: [1, 1, 0],
    }],
    next: s => [0, 1].flatMap(i => {
      if (s.phase[i] === 'done' || (locked && s.phase[1 - i] === 'read')) return [];
      const t = structuredClone(s);
      if (s.phase[i] === 'ready') {
        t.phase[i] = 'read';
        t.read[i] = kind === 'coalesce' ? s.versions : kind === 'restore' ? s.trash[0]! : s.value;
        return [{action: `${i}.read`, state: t}];
      }
      t.phase[i] = 'done';
      if (kind === 'stamp') {
        // Both submit content=1; a stale 0 falsely reattributes the block.
        t.value = 1;
        if (s.read[i] !== 1) t.author = i + 1;
        if (s.first === -1) t.first = i;
      } else if (kind === 'checkpoint') {
        // Actor 0 checkpoints the captured name; actor 1 renames it to 1.
        t.value = i === 0 ? s.read[i]! : 1;
      } else if (kind === 'restore') {
        // Actor 1 restores then retrashes a new batch. Actor 0 must select
        // descendants using the timestamp from its UPDATE statement snapshot.
        if (i === 1) {
          t.trash[0] = 2;
          t.trash[1] = 2;
        } else {
          const selectedBatch = staleRestore ? s.read[i] : s.trash[0];
          t.trash = s.trash.map((batch, id) => id === 0 || batch === selectedBatch ? -1 : batch);
        }
      } else if (s.read[i] === 0) {
        t.versions++;
        t.captured[i] = true;
      }
      return [{action: `${i}.write`, state: t}];
    }),
    invariants: kind === 'restore' ? {} : {
      W8: s => {
        if (!s.phase.every(phase => phase === 'done')) return true;
        if (kind === 'stamp') return s.author === s.first + 1;
        if (kind === 'checkpoint') return s.value === 1;
        return s.versions === 1;
      },
    },
    transitionInvariants: kind !== 'restore' ? {} : {
      W8: (before, action, after) => {
        if (action !== '0.write') return true;
        const expectedIds = before.trash.flatMap((batch, id) => batch === before.trash[0] ? [id] : []);
        const clearedIds = after.trash.flatMap((batch, id) =>
          batch === -1 && before.trash[id] !== -1 ? [id] : []);
        return JSON.stringify(clearedIds) === JSON.stringify(expectedIds);
      },
    },
    terminal: s => s.phase.every(phase => phase === 'done'),
  };
}
