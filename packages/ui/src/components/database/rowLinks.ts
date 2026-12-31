import {ROW_LINKS_MAX, RowLinksError, syncInverseUpdates, type DataClient, type DatabaseRow, type RowLinksInput, type StoredDatabase} from '@book.dev/sdk';
import {isRefused} from '@/components/settings/adminGate';
import {isHere, originOf} from '@/lib/unsavedProperties';

/** Where the rows are that a two-way property links to, and their property that links back. */
export interface OtherEnd {
  databaseId: string;
  propertyId: string;
}

export function otherEndOf(database: StoredDatabase, propertyId: string): OtherEnd | null {
  const property = database.schema.properties.find(({id}) => id === propertyId);
  if (property?.type === 'dependency' && property.syncedPropertyId) return {databaseId: database.id, propertyId: property.syncedPropertyId};
  if (property?.type === 'relation' && property.reversePropertyId && property.relationDatabaseId) {
    return {databaseId: property.relationDatabaseId, propertyId: property.reversePropertyId};
  }
  return null;
}

const idsIn = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);

type Row = Pick<DatabaseRow, 'id' | 'properties'>;

/**
 * Servers that give a database its `rev` keep the values that an edit doesn't name. The oldest
 * ones replace them all, so an edit has to send them all.
 */
const keepsTheRest = (database: StoredDatabase): boolean => database.rev !== undefined;

const turns = new WeakMap<DataClient, Promise<unknown>>();
/** Run `work` when what was here before it is done. */
export function inTurn<T>(client: DataClient, work: () => Promise<T>): Promise<T> {
  const before = turns.get(client);
  const result = before ? before.then(work) : work();
  const done: Promise<unknown> = result.catch(() => undefined).then(() => { if (turns.get(client) === done) turns.delete(client); });
  turns.set(client, done);
  return result;
}

/** The same for what saves something. It isn't sent if another library is open by then, or somebody
 *  else is here. */
function saveInTurn<T>(client: DataClient, work: () => Promise<T>): Promise<T> {
  const from = originOf(client);
  return inTurn(client, () => isHere(from) ? work() : Promise.reject(new Error('This was changed in another library, or by somebody else')));
}

/**
 * Save the values of a row that `changed`; `all` are those it shows. It may show links that aren't
 * saved, or not show those that are, so they are never sent along.
 */
export function saveChanged(client: DataClient, database: StoredDatabase, rowId: string, all: Record<string, unknown>, changed: string[]): Promise<DatabaseRow> {
  const only = Object.fromEntries(changed.map((id) => [id, all[id]]));
  if (keepsTheRest(database)) return client.updateRow(database.id, rowId, {properties: only});
  if (!database.schema.properties.some(({id}) => otherEndOf(database, id))) return client.updateRow(database.id, rowId, {properties: all});
  return saveInTurn(client, async () => {
    const now = (await client.listRows(database.id)).find(({id}) => id === rowId)?.properties ?? all;
    return client.updateRow(database.id, rowId, {properties: {...now, ...only}});
  });
}

/**
 * Save the links of a row at both ends, or at neither. Gives the rows that changed as the library
 * has them now. `row` is as it was before; `value` is what its property is to hold.
 */
export function saveLinks(client: DataClient, database: StoredDatabase, row: Row, propertyId: string, value: unknown): Promise<DatabaseRow[]> {
  const [before, after] = [idsIn(row.properties[propertyId]), idsIn(value)];
  const add = after.filter((id) => !before.includes(id));
  const remove = before.filter((id) => !after.includes(id));
  if (add.length + remove.length === 0) return Promise.resolve([]);
  return saveInTurn(client, async () => {
    const saved = new Map<string, DatabaseRow>();
    const sent: RowLinksInput[] = [];
    try {
      for (const part of inParts(propertyId, add, remove)) {
        sent.push(part);
        const result = await client.linkRows(database.id, row.id, part);
        if (!result) return await saveOneByOne(client, database, row, propertyId, add, remove);
        for (const one of [...result.linked, result.row]) saved.set(one.id, one);
      }
      return [...saved.values()];
    } catch (error) {
      // Somebody has made it a one-way property meanwhile.
      if (error instanceof RowLinksError && error.code === 'not-two-way') return [await client.updateRow(database.id, row.id, {properties: {[propertyId]: after}})];
      // All parts or none. The last one can have been saved, when its answer got lost.
      if (sent.length > 1) {
        for (const part of sent.reverse()) await client.linkRows(database.id, row.id, {propertyId, add: part.remove, remove: part.add}).catch(() => undefined);
      }
      throw error;
    }
  });
}

/** As many requests as it takes; nearly always one. */
function inParts(propertyId: string, add: string[], remove: string[]): RowLinksInput[] {
  const parts: RowLinksInput[] = [];
  for (let at = 0; at < add.length + remove.length; at += ROW_LINKS_MAX) {
    const end = at + ROW_LINKS_MAX;
    parts.push({propertyId, add: add.slice(at, end), remove: remove.slice(Math.max(0, at - add.length), Math.max(0, end - add.length))});
  }
  return parts;
}

/** It can't be opened, or is gone. */
const isClosed = (error: unknown): boolean => isRefused(error) || (error instanceof Error && /\(404\b/.test(error.message));

/**
 * For a server that can't save both ends at once. The other ends go first, so that nothing is
 * saved when one of them is refused, and what was saved before a failure is taken back. Only a
 * connection that is lost halfway can still leave one end behind.
 */
async function saveOneByOne(client: DataClient, database: StoredDatabase, row: Row, propertyId: string, add: string[], remove: string[]): Promise<DatabaseRow[]> {
  const end = otherEndOf(database, propertyId)!;
  const merges = keepsTheRest(database);
  // A damaged value keeps the links that are in it.
  const linksOf = (rows: Row[], id: string, property: string): string[] => {
    const had = rows.find((one) => one.id === id)?.properties[property];
    return typeof had === 'string' && had ? [had] : idsIn(had);
  };
  const save = (databaseId: string, rows: Row[], id: string, property: string, links: string[]): Promise<DatabaseRow> =>
    client.updateRow(databaseId, id, {properties: {...(merges ? {} : rows.find((one) => one.id === id)?.properties), [property]: links}});
  /** What the rows at the other end are to hold, where that is not what they hold. */
  const updates = (rows: DatabaseRow[], more: string[], less: string[]) => syncInverseUpdates(
    row.id, less, more, rows.map((one) => ({...one, properties: {[end.propertyId]: linksOf(rows, one.id, end.propertyId)}})), end.propertyId);

  const others = await client.listRows(end.databaseId).catch((error: unknown) => {
    if (add.length > 0 || !isClosed(error)) throw error;
    return []; // then the links to it can still go
  });
  if (add.some((id) => !others.some((other) => other.id === id))) throw new RowLinksError(404, 'row-not-found', 'a row to link to was not found');
  const mine: Row[] = end.databaseId === database.id ? others : await client.listRows(database.id);
  const before = linksOf(mine, row.id, propertyId);
  const after = [...before.filter((id) => !remove.includes(id)), ...add.filter((id) => !before.includes(id))];

  const saved: DatabaseRow[] = [];
  const tried = new Set<string>();
  try {
    for (const {rowId, value} of updates(others, add, remove)) {
      tried.add(rowId);
      saved.push(await save(end.databaseId, others, rowId, end.propertyId, value));
    }
  } catch (error) {
    await takeBack();
    throw isRefused(error) ? new RowLinksError(403, 'rows-refused', 'a row at the other end can only be read', 1) : error;
  }
  try {
    // A row can be linked to itself.
    const own = saved.find((one) => one.id === row.id);
    return [await save(database.id, own ? [own] : mine, row.id, propertyId, after), ...saved.filter((one) => one.id !== row.id)];
  } catch (error) {
    // Without an answer it can have been saved all the same.
    if (!isRefused(error)) await save(database.id, mine, row.id, propertyId, before).catch(() => undefined);
    await takeBack();
    throw error;
  }

  async function takeBack(): Promise<void> {
    if (tried.size === 0) return;
    const now = await client.listRows(end.databaseId).catch(() => others);
    for (const {rowId, value} of updates(now, remove, add)) {
      if (tried.has(rowId)) await save(end.databaseId, now, rowId, end.propertyId, value).catch(() => undefined);
    }
  }
}
