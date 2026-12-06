import type {Model, Transition} from '../explore';

export type ImportDecision = (
  current: {data: unknown; updatedAt: string} | null,
  data: unknown,
  base: string,
) => 'missing' | 'unchanged' | 'conflict' | 'update';

/** Truth table for the finite model domain, independent of production branches.
 * Rows are file bases 0/1/2; columns are row stamps 0/1/2. */
const divergentDecision = [
  ['update', 'conflict', 'conflict'],
  ['update', 'update', 'conflict'],
  ['update', 'update', 'update'],
] as const;
export const referenceImportDecision: ImportDecision = (current, data, base) => {
  if (!current) return 'missing';
  const sameContent = JSON.stringify(current.data) === JSON.stringify(data);
  const row = divergentDecision[Number(base)];
  const divergent = row?.[Number(current.updatedAt)];
  if (!divergent) throw new Error('reference decision outside stamps 0/1/2');
  return [divergent, 'unchanged' as const][Number(sameContent)]!;
};

export interface MirrorOptions {
  mode: 'same' | 'older' | 'newer' | 'version';
  duplicateCopies?: boolean;
}

/** One app transaction, one external edit, two watcher deliveries, one flush.
 * Stamps are transaction START times, not commit ordering. `same` also models
 * an unstamped write. Version mode assumes EVERY write increments under lock.
 * Import read+write is atomic here (PGlite); PostgreSQL TOCTOU is not covered.
 */
export function mirrorModel(decide: ImportDecision, {mode, duplicateCopies = false}: MirrorOptions): Model<State> {
  return {
    name: `mirror/${mode}/${duplicateCopies}`,
    init: () => [{
      db: 'base',
      stamp: '1',
      rev: 0,
      app: 0,
      external: false,
      file: 'base',
      base: '1',
      fileRev: 0,
      imports: 0,
      copies: 0,
      lost: false,
      flushed: false,
    }],
    next: (s) => {
      const edges: Transition<State>[] = [];
      const add = (action: string, patch: Partial<State>) => edges.push({action, state: {...s, ...patch}});
      if (s.app === 0) add('app.begin', {app: 1});
      if (s.app === 1) {
        add('app.commit', {
          app: 2,
          db: 'app',
          rev: s.rev + 1,
          stamp: mode === 'older' ? '0' : mode === 'newer' ? '2' : '1',
        });
      }
      if (!s.external) add('external.edit', {external: true, file: 'external'});
      if (s.external && s.imports < 2) {
        // Hypothetical version guard compares numeric revisions under the same
        // atomic import assumption. It is not production timestamp logic.
        const decision = mode === 'version'
          ? s.db === s.file ? 'unchanged' : s.rev > s.fileRev ? 'conflict' : 'update'
          : decide({data: s.db, updatedAt: s.stamp}, s.file, s.base);
        add(`import.${decision}`, {
          imports: s.imports + 1,
          ...(decision === 'update' ? {
            db: s.file,
            rev: s.rev + 1,
            lost: s.lost || (s.db === 'app' && s.fileRev < s.rev),
          } : {}),
          ...(decision === 'conflict' ? {copies: duplicateCopies ? s.copies + 1 : 1} : {}),
        });
      }
      if (!s.flushed) add('flush', {flushed: true, file: s.db, base: s.stamp, fileRev: s.rev});
      return edges;
    },
    invariants: {
      M1: s => !s.lost,
      M2: s => s.copies <= 1,
    },
    terminal: s => s.app === 2 && s.external && s.imports === 2 && s.flushed,
  };
}
interface State {
  db: string;
  stamp: string;
  rev: number;
  app: number;
  external: boolean;
  file: string;
  base: string;
  fileRev: number;
  imports: number;
  copies: number;
  lost: boolean;
  flushed: boolean;
}
