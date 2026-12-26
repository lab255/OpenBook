import type {DataClient, DatabaseSchema, StoredDatabase} from '@book.dev/sdk';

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

function editedList<T extends {id: string}>(base: T[], edit: T[], current: T[]): T[] {
  if (base === edit) return current;
  const before = new Map(base.map((item) => [item.id, item]));
  const changes = new Map(edit.map((item) => [item.id, item]));
  const result = current.filter((item) => !before.has(item.id) || changes.has(item.id)).map((item) => {
    const original = before.get(item.id);
    return original ? editedFields(original, changes.get(item.id)!, item) : item;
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

// Serialize read/modify/write across mounted copies without coupling workspaces.
const pending = new WeakMap<DataClient, Map<string, Promise<StoredDatabase>>>();

const listeners = new WeakMap<DataClient, Set<(database: StoredDatabase) => void>>();

export function subscribeSchema(client: DataClient, receive: (database: StoredDatabase) => void) {
  const subscribers = listeners.get(client) ?? new Set<typeof receive>();
  listeners.set(client, subscribers);
  subscribers.add(receive);
  return () => { subscribers.delete(receive); };
}

export interface ColumnInsertion {
  anchorId: string;
  propertyId: string;
}

export async function saveDatabaseSchema(client: DataClient, database: StoredDatabase, edit: DatabaseSchema, insertion?: ColumnInsertion) {
  const {id, schema: base} = database;
  const queue = pending.get(client) ?? new Map<string, Promise<StoredDatabase>>();
  pending.set(client, queue);
  const previous = queue.get(id);
  const write = async () => {
    const latest = await client.getDatabase(id);
    if (!latest) throw new Error('Database not found');
    const current = latest.schema;
    const schema = editedFields(base, edit, current);
    schema.properties = editedList(base.properties, edit.properties, current.properties);
    schema.views = editedList(base.views, edit.views, current.views);
    if (edit.propertyGroups !== base.propertyGroups) {
      schema.propertyGroups = editedList(base.propertyGroups ?? [], edit.propertyGroups ?? [], current.propertyGroups ?? []);
    }
    if (edit.templates !== base.templates) {
      schema.templates = editedList(base.templates ?? [], edit.templates ?? [], current.templates ?? []);
    }
    if (insertion) {
      const anchor = current.properties.find((p) => p.id === insertion.anchorId);
      if (anchor) schema.properties = schema.properties.map((p) =>
        p.id === insertion.propertyId ? {...p, groupId: anchor.groupId} : p);
    }
    return client.updateDatabase(id, {schema});
  };
  const task = previous ? previous.then(write, write) : write();
  queue.set(id, task);
  try {
    const updated = await task;
    // A later optimistic edit must not be rolled back by an earlier response.
    if (queue.get(id) === task) listeners.get(client)?.forEach((receive) => receive(updated));
    return updated;
  } finally {
    if (queue.get(id) === task) queue.delete(id);
  }
}
