import type {Model, Transition} from '../explore';

export type ImportDecision = (
  current: {data: unknown; updatedAt: string} | null,
  data: unknown,
  base: string,
) => 'missing' | 'unchanged' | 'conflict' | 'update';

/** Independent reference for model tests; the server binds its real guard. */
export const referenceImportDecision: ImportDecision = (current, data, base) => {
  if (current === null) return 'missing';
  if (JSON.stringify(current.data) === JSON.stringify(data)) return 'unchanged';
  if (current.updatedAt > base) return 'conflict';
  return 'update';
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
        const decision = decide(
          {data: s.db, updatedAt: mode === 'version' ? String(s.rev) : s.stamp},
          s.file,
          mode === 'version' ? String(s.fileRev) : s.base,
        );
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

interface RecoveryOptions {
  equalStamp?: boolean;
  omitReconcile?: boolean;
  echoOwnWrite?: boolean;
  churnWhenConverged?: boolean;
}

/** One committed update, crash at each pipeline boundary, fresh boot from durable
 * index/journal/file. Reconcile uses stamps exactly as production does. */
export function recoveryModel({
  equalStamp = false,
  omitReconcile = false,
  echoOwnWrite = false,
  churnWhenConverged = false,
}: RecoveryOptions = {}): Model<Recovery> {
  return {
    name: `recovery/${equalStamp}/${omitReconcile}/${echoOwnWrite}/${churnWhenConverged}`,
    init: () => [{
      step: 0,
      db: 0,
      file: 0,
      index: 0,
      journal: false,
      crashed: false,
      recovered: false,
      writes: 0,
      echo: false,
    }],
    next: s => {
      if (s.recovered) return [];
      if (s.crashed) {
        const pending = s.journal || (!omitReconcile && !equalStamp && s.index !== s.db);
        return [{
          action: 'boot.replay.reconcile',
          state: {
            ...s,
            file: pending ? s.db : s.file,
            index: pending ? s.db : s.index,
            journal: false,
            recovered: true,
            writes: churnWhenConverged ? 1 : 0,
            echo: echoOwnWrite,
          },
        }];
      }
      const edges: Transition<Recovery>[] = [{action: 'crash', state: {...s, crashed: true}}];
      const names = ['commit', 'publish', 'enqueue', 'journal.persist', 'file.write', 'index.persist'];
      if (s.step < names.length) {
        edges.push({
          action: names[s.step]!,
          state: {
            ...s,
            step: s.step + 1,
            ...(s.step === 0 ? {db: 1} : {}),
            ...(s.step === 3 ? {journal: true} : {}),
            ...(s.step === 4 ? {file: s.db} : {}),
            ...(s.step === 5 ? {index: s.db, journal: false} : {}),
          },
        });
      }
      return edges;
    },
    invariants: {
      M3: s => !s.recovered || s.file === s.db,
      M4: s => !s.recovered || (!s.echo && s.writes === 0),
    },
    terminal: s => s.recovered,
  };
}
interface Recovery {
  step: number;
  db: number;
  file: number;
  index: number;
  journal: boolean;
  crashed: boolean;
  recovered: boolean;
  writes: number;
  echo: boolean;
}
