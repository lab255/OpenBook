import {waitForSave} from '@/lib/saveDeadline';
import {encodeVisiblePropertyIds, explicitPropertyIds, type DataClient, type DatabaseConflict, type DatabaseSchema, type StoredDatabase} from '@book.dev/sdk';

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

// JSONB may reorder object keys. Compare values rather than reference
// identity across devices, keeping the order of arrays significant.
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys({...a, ...b}).every((key) =>
    same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

function conflict(): never {
  throw new Error('Database setup changed');
}

function editedFields<T extends object>(base: T, edit: T, current: T, lists: (keyof T)[] = []): T {
  if (base === edit) return current;
  const result = {...current};
  for (const key of Object.keys({...base, ...edit}) as (keyof T)[]) {
    if (lists.includes(key) || same(base[key], edit[key])) continue;
    if (!same(base[key], current[key]) && !same(edit[key], current[key])) conflict();
    result[key] = edit[key];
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
  const live = new Map(current.map((item) => [item.id, item]));
  for (const item of base) {
    if (!changes.has(item.id) && !live.has(item.id)) continue;
    if (!changes.has(item.id) && !same(item, live.get(item.id))) conflict();
    if (!live.has(item.id) && !same(item, changes.get(item.id))) conflict();
  }
  const result = current.filter((item) => !before.has(item.id) || changes.has(item.id)).map((item) => {
    const original = before.get(item.id);
    return original ? merge(original, changes.get(item.id)!, item) : item;
  });
  // A field edit must not undo a reorder. Only impose local order when
  // existing items actually moved, leaving unfamiliar items in their slots.
  const kept = base.filter((item) => changes.has(item.id));
  const order = edit.filter((item) => before.has(item.id));
  if (kept.some((item, i) => item.id !== order[i].id)) {
    const existing = result.filter((item) => before.has(item.id));
    if (kept.some((item, i) => item.id !== existing[i]?.id)) conflict();
    const byId = new Map(result.map((item) => [item.id, item]));
    const moved = order.filter((item) => byId.has(item.id));
    let i = 0;
    result.forEach((item, index) => {
      if (before.has(item.id)) result[index] = byId.get(moved[i++].id)!;
    });
  }
  edit.forEach((item, i) => {
    if (before.has(item.id)) return;
    if (live.has(item.id)) conflict();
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

// One save is several requests, and an answer that asks for another try is no failure. So
// leaving the app goes by how the save as a whole ends.
const running: string[] = [];
let failed = 0;
export const schemaSaves = {
  running: (id?: string): boolean => id === undefined ? running.length > 0 : running.includes(id),
  /** How many have failed since the app started. */
  failed: (): number => failed,
};

// A browser page that closes can't wait for the read, so a save that is still reading can send
// its change at once. It starts from what the panel showed and says which revision that was:
// the server refuses it if anyone changed the setup since, just as after a read. That needs a
// setup as the server sent it, not one with an earlier edit the server hasn't confirmed.
const reading = new Set<() => void>();
export const sendSchemaSaves = (): void => reading.forEach((send) => send());
const local = new WeakSet<DatabaseSchema>();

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

export function mergeSchema(base: DatabaseSchema, edit: DatabaseSchema, current: DatabaseSchema, insertion?: ColumnInsertion) {
  const schema = editedFields(base, edit, current, ['properties', 'views', 'propertyGroups', 'templates']);
  schema.properties = editedList(base.properties, edit.properties, current.properties, (original, changed, stored) => {
    const property = editedFields(original, changed, stored, changed.options ? ['options'] : []);
    if (changed.options && changed.options !== original.options) {
      property.options = editedList(original.options ?? [], changed.options, stored.options ?? []);
    }
    return property;
  });
  // A previously unpinned view may have been pinned by another panel
  // while this one added a column. Include that view even for an implicit list.
  const views = insertion?.viewId ? [...edit.views] : edit.views;
  schema.views = editedList(base.views, views, current.views, (original, changed, stored) => {
    // Form lists have different title and empty semantics.
    if (original.type === 'form' || changed.type === 'form' || stored.type === 'form') return editedFields(original, changed, stored);
    const view = editedFields(original, changed, stored, ['visiblePropertyIds']);
    const unchanged = changed.visiblePropertyIds === original.visiblePropertyIds;
    if (unchanged && (insertion?.viewId !== view.id || !explicitPropertyIds(stored))) return view;
    const before = explicitPropertyIds(original) ?? base.properties.map((p) => p.id);
    const now = explicitPropertyIds(stored) ?? current.properties.map((p) => p.id);
    if (!unchanged && same(before, now)) return {...view, visiblePropertyIds: changed.visiblePropertyIds};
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
    if (!anchor) conflict();
    schema.properties = schema.properties.map((p) =>
      p.id === insertion.propertyId ? {...p, groupId: anchor.groupId} : p);
  }
  if (insertion?.viewId && !current.views.some((view) => view.id === insertion.viewId)) conflict();
  const groups = new Set(schema.propertyGroups?.map((group) => group.id));
  const oldGroups = new Set(base.propertyGroups?.map((group) => group.id));
  if (schema.properties.some((p) => p.groupId && oldGroups.has(p.groupId) && !groups.has(p.groupId))) conflict();
  return schema;
}

type ReviewedSchema = Pick<StoredDatabase, 'id' | 'schema'> & {requiredPropertyId: string | undefined; signal?: AbortSignal};

export async function saveDatabaseSchema(client: SchemaClient, database: StoredDatabase | ReviewedSchema, edit: DatabaseSchema | string | null, insertion?: ColumnInsertion) {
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
    let early: Promise<StoredDatabase | null> | undefined;
    const send = () => {
      if (previous || early || !('rev' in database) || database.rev === undefined || local.has(base)) return;
      const patch = typeof edit === 'object' && edit !== null ? {schema: mergeSchema(base, edit, base, insertion)} : {name: edit};
      early = client.updateDatabase(id, {expectedRev: database.rev, ...patch}).catch(() => null);
    };
    reading.add(send);
    const latest = await client.getDatabase(id).catch((error: unknown) => {
      if (early) return null;
      throw error;
    }).finally(() => reading.delete(send));
    // Only if the page is still here, or back.
    const sent = await early;
    if (sent) return sent;
    if (expired) throw new Error('Database save timed out');
    if (!latest) throw new Error('Database not found');
    let snapshot = latest;
    // Always replay the original edit over the confirmed snapshot, never
    // resend a stale replacement with the new revision.
    for (let attempt = 0; ; attempt++) {
      rollback = snapshot;
      // Even a reviewed rename to the original name needs a live target.
      if ('requiredPropertyId' in database && database.requiredPropertyId &&
        !snapshot.schema.properties.some((p) => p.id === database.requiredPropertyId)) conflict();
      const guard = snapshot.rev === undefined ? {} : {expectedRev: snapshot.rev};
      const patch = typeof edit === 'object' && edit !== null
        ? {schema: mergeSchema(base, edit, snapshot.schema, insertion)}
        : {name: edit};
      if ('name' in patch && (!('name' in database) || (database.name !== snapshot.name && patch.name !== snapshot.name))) conflict();
      submitted = patch.schema;
      try {
        if ('signal' in database) database.signal?.throwIfAborted();
        return await client.updateDatabase(id, {...guard, ...patch});
      } catch (error) {
        const details = (error as {details?: DatabaseConflict})?.details;
        if (expired || details?.code !== 'rev-conflict' || details.entity?.kind !== 'database' || details.entity.id !== id) throw error;
        const current = details.current ?? await client.getDatabase(id);
        if (!current || expired) throw error;
        rollback = current;
        if (attempt || current.rev === undefined) throw error;
        snapshot = current;
      }
    }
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
        if ((typeof edit === 'string' || edit === null) && stored.name === edit) return stored;
        if (submitted && editPresent(rollback?.schema, submitted, stored.schema)) return stored;
        rollback = stored;
        unverified = false;
      }
    }
    throw new Error('Database save timed out');
  };
  const task = previous ? previous.then(run, () => run()) : run();
  queue.set(id, task);
  if (typeof edit === 'object' && edit) local.add(edit);
  running.push(id);
  try {
    const updated = await task;
    // A later optimistic edit must not be rolled back by an earlier response.
    if (queue.get(id) === task) listeners.get(client)?.forEach((receive) => receive(updated, id));
    return updated;
  } catch (error) {
    failed++;
    if (unverified) throw new UnverifiedSchemaSaveError('Could not verify database save');
    if (queue.get(id) === task) listeners.get(client)?.forEach((receive) => receive(rollback ?? null, id));
    throw error;
  } finally {
    running.splice(running.indexOf(id), 1);
    if (queue.get(id) === task) queue.delete(id);
  }
}
