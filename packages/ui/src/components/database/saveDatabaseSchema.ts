import {waitForSave} from '@/lib/saveDeadline';
import {encodeVisiblePropertyIds, explicitPropertyIds, type DataClient, type DatabaseSchema, type StoredDatabase} from '@book.dev/sdk';

// Independent of the short best-effort flush used when leaving a page.
export const SCHEMA_SAVE_TIMEOUT_MS = 15_000;

export class UnverifiedSchemaSaveError extends Error {}

// Compare only what we sent that differed from the preflight read. Another
// panel may have changed unrelated fields before the verification GET.
function editPresent(before: unknown, sent: unknown, actual: unknown): boolean {
  if (before === sent || sent === actual) return true;
  if (!sent || typeof sent !== 'object' || !actual || typeof actual !== 'object') return false;
  if (Array.isArray(sent)) {
    if (!Array.isArray(actual)) return false;
    const prior = Array.isArray(before) ? before : [];
    if (sent.every((item) => typeof item?.id === 'string') && prior.every((item) => typeof item?.id === 'string')) {
      const old = new Map(prior.map((item) => [item.id, item]));
      const current = new Map(actual.map((item) => [item?.id, item]));
      const ids = new Set(sent.map((item) => item.id));
      if (prior.some((item) => !ids.has(item.id) && current.has(item.id))) return false;
      const ordered = actual.filter((item) => ids.has(item?.id));
      return sent.every((item, i) => item.id === ordered[i]?.id && editPresent(old.get(item.id), item, current.get(item.id)));
    }
    return sent.length === actual.length && sent.every((item, i) => editPresent(undefined, item, actual[i]));
  }
  const old = (before ?? {}) as Record<string, unknown>;
  return Object.keys({...old, ...sent}).every((key) =>
    editPresent(old[key], (sent as Record<string, unknown>)[key], (actual as Record<string, unknown>)[key]));
}

// The row stream doesn't carry schema changes. Replay the fields this panel
// actually edited over the current record, including explicit clears.
function editedFields<T extends object>(base: T, edit: T, current: T): T {
  if (base === edit) return current;
  const result = {...current};
  for (const key of Object.keys({...base, ...edit}) as (keyof T)[]) {
    if (base[key] !== edit[key]) result[key] = edit[key];
  }
  return result;
}

function editedList<T extends {id: string}>(
  base: T[], edit: T[], current: T[],
  merge: (original: T, changed: T, latest: T) => T = editedFields,
): T[] {
  if (base === edit) return current;
  const before = new Map(base.map((item) => [item.id, item]));
  const changes = new Map(edit.map((item) => [item.id, item]));
  const result = current.filter((item) => !before.has(item.id) || changes.has(item.id)).map((item) => {
    const original = before.get(item.id);
    return original ? merge(original, changes.get(item.id)!, item) : item;
  });
  // A field edit must not undo a reorder. Only impose local order when
  // existing items actually moved, leaving unfamiliar items in their slots.
  const kept = base.filter((item) => changes.has(item.id));
  const order = edit.filter((item) => before.has(item.id));
  if (kept.some((item, i) => item.id !== order[i].id)) {
    const byId = new Map(result.map((item) => [item.id, item]));
    const moved = order.filter((item) => byId.has(item.id));
    let i = 0;
    result.forEach((item, index) => {
      if (before.has(item.id)) result[index] = byId.get(moved[i++].id)!;
    });
  }
  edit.forEach((item, i) => {
    if (before.has(item.id)) return;
    const anchor = edit[i - 1];
    if (!anchor || result[result.length - 1]?.id === anchor.id) {
      result.splice(anchor ? result.length : 0, 0, item);
      return;
    }
    const index = result.findIndex((p) => p.id === anchor.id);
    result.splice(index < 0 ? result.length : index + 1, 0, item);
  });
  return result;
}

type SchemaClient = Pick<DataClient, 'getDatabase' | 'updateDatabase'>;

// Serialize read/modify/write across mounted copies without coupling workspaces.
const pending = new WeakMap<SchemaClient, Map<string, Promise<StoredDatabase>>>();

const listeners = new WeakMap<SchemaClient, Set<(database: StoredDatabase | null, id: string) => void>>();

export function subscribeSchema(client: DataClient, receive: (database: StoredDatabase | null, id: string) => void) {
  const subscribers = listeners.get(client) ?? new Set<typeof receive>();
  listeners.set(client, subscribers);
  subscribers.add(receive);
  return () => { subscribers.delete(receive); };
}

export interface ColumnInsertion {
  anchorId?: string;
  viewId?: string;
  propertyId: string;
}

export async function saveDatabaseSchema(client: SchemaClient, database: StoredDatabase, edit: DatabaseSchema, insertion?: ColumnInsertion) {
  const {id, schema: base} = database;
  const queue = pending.get(client) ?? new Map<string, Promise<StoredDatabase>>();
  pending.set(client, queue);
  const previous = queue.get(id);
  let rollback: StoredDatabase | undefined;
  let expired = false;
  let submitted: DatabaseSchema | undefined;
  let unverified = false;
  const write = async (prior?: StoredDatabase) => {
    rollback = prior;
    // A timed-out PATCH may have landed. Always read again, including
    // after a rejected predecessor. Never issue a PATCH from a late GET.
    const latest = await client.getDatabase(id);
    if (expired) throw new Error('Database save timed out');
    if (!latest) throw new Error('Database not found');
    rollback = latest;
    const current = latest.schema;
    const schema = editedFields(base, edit, current);
    schema.properties = editedList(base.properties, edit.properties, current.properties, (original, changed, stored) => {
      const property = editedFields(original, changed, stored);
      if (changed.options && changed.options !== original.options) {
        property.options = editedList(original.options ?? [], changed.options, stored.options ?? []);
      }
      return property;
    });
    // A previously unpinned view may have been pinned by another panel
    // while this one added a column. Include that view even for an implicit list.
    const views = insertion?.viewId ? [...edit.views] : edit.views;
    schema.views = editedList(base.views, views, current.views, (original, changed, stored) => {
      const view = editedFields(original, changed, stored);
      // Form lists have different title and empty semantics.
      if (original.type === 'form' || changed.type === 'form' || stored.type === 'form') return view;
      const unchanged = changed.visiblePropertyIds === original.visiblePropertyIds;
      if (unchanged && (insertion?.viewId !== view.id || !explicitPropertyIds(stored))) return view;
      const before = explicitPropertyIds(original) ?? base.properties.map((p) => p.id);
      const now = explicitPropertyIds(stored) ?? current.properties.map((p) => p.id);
      if (!unchanged && before.length === now.length && before.every((id, i) => id === now[i])) return view;
      const next = explicitPropertyIds(changed) ?? edit.properties.map((p) => p.id);
      const ids = (values: string[]) => values.map((id) => ({id}));
      const merged = editedList(ids(before), ids(next), ids(now)).map((p) => p.id);
      return {...view, visiblePropertyIds: encodeVisiblePropertyIds(merged)};
    });
    if (edit.propertyGroups !== base.propertyGroups) {
      schema.propertyGroups = editedList(base.propertyGroups ?? [], edit.propertyGroups ?? [], current.propertyGroups ?? []);
    }
    if (edit.templates !== base.templates) {
      schema.templates = editedList(base.templates ?? [], edit.templates ?? [], current.templates ?? []);
    }
    if (insertion?.anchorId) {
      const anchor = current.properties.find((p) => p.id === insertion.anchorId);
      if (anchor) schema.properties = schema.properties.map((p) =>
        p.id === insertion.propertyId ? {...p, groupId: anchor.groupId} : p);
    }
    submitted = schema;
    return client.updateDatabase(id, {schema});
  };
  const run = async (prior?: StoredDatabase) => {
    const work = write(prior);
    if (await waitForSave(work, Date.now() + SCHEMA_SAVE_TIMEOUT_MS)) return work;
    expired = true;
    // Neither database transport supports cancellation. A missing PATCH
    // response can mean a successful commit, so verify before rolling back.
    unverified = true;
    const read = client.getDatabase(id);
    if (await waitForSave(read, Date.now() + SCHEMA_SAVE_TIMEOUT_MS)) {
      const stored = await read;
      if (stored) {
        if (submitted && editPresent(rollback?.schema, submitted, stored.schema)) return stored;
        rollback = stored;
        unverified = false;
      }
    }
    throw new Error('Database save timed out');
  };
  const task = previous ? previous.then(run, () => run()) : run();
  queue.set(id, task);
  try {
    const updated = await task;
    // A later optimistic edit must not be rolled back by an earlier response.
    if (queue.get(id) === task) listeners.get(client)?.forEach((receive) => receive(updated, id));
    return updated;
  } catch (error) {
    if (unverified) throw new UnverifiedSchemaSaveError('Could not verify database save');
    if (queue.get(id) === task) listeners.get(client)?.forEach((receive) => receive(rollback ?? null, id));
    throw error;
  } finally {
    if (queue.get(id) === task) queue.delete(id);
  }
}
