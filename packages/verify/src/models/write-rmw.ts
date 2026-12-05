import type {Model} from '../explore';

export type RmwKind = 'stamp' | 'checkpoint' | 'restore' | 'coalesce';
interface State {
  pc: number[];
  read: number[];
  value: number;
  author: number;
  first: number;
  versions: number;
  captured: boolean[];
  stamp: number;
}
/** READ COMMITTED statement snapshots, two writers, one page, no retries.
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
      pc: [0, 0],
      read: [-1, -1],
      value: 0,
      author: 0,
      first: -1,
      versions: 0,
      captured: [false, false],
      stamp: 1,
    }],
    next: s => [0, 1].flatMap(i => {
      if (s.pc[i] === 2 || (locked && s.pc[1 - i] === 1)) return [];
      const t = structuredClone(s);
      if (s.pc[i] === 0) {
        t.pc[i] = 1;
        t.read[i] = kind === 'coalesce' ? s.versions : kind === 'restore' ? s.stamp : s.value;
        return [{action: `${i}.read`, state: t}];
      }
      t.pc[i] = 2;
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
        t.stamp = i === 1 ? 2 : 0;
        if (i === 0) {
          const selectedBatch = staleRestore ? s.read[i] : s.stamp;
          t.value = selectedBatch === s.stamp ? 0 : 1;
        }
      } else if (s.read[i] === 0) {
        t.versions++;
        t.captured[i] = true;
      }
      return [{action: `${i}.write`, state: t}];
    }),
    invariants: {
      W8: s => {
        if (!s.pc.every(pc => pc === 2)) return true;
        if (kind === 'stamp') return s.author === s.first + 1;
        if (kind === 'checkpoint') return s.value === 1;
        if (kind === 'restore') return s.value === 0;
        return s.versions === 1;
      },
    },
    terminal: s => s.pc.every(pc => pc === 2),
  };
}
