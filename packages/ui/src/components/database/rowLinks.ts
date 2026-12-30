import {RowLinksError, syncInverseUpdates, type DataClient, type DatabaseRow, type StoredDatabase} from '@book.dev/sdk';
import {isRefused} from '@/components/settings/adminGate';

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
 * Save the links of a row at both ends, or at neither. Gives the rows that changed as the library
 * has them now. `row` is as it was before; `value` is what its property is to hold.
 */
export async function saveLinks(client: DataClient, database: StoredDatabase, row: Row, propertyId: string, value: unknown): Promise<DatabaseRow[]> {
  const end = otherEndOf(database, propertyId)!;
  const [before, after] = [idsIn(row.properties[propertyId]), idsIn(value)];
  const add = after.filter((id) => !before.includes(id));
  const remove = before.filter((id) => !after.includes(id));
  if (add.length + remove.length === 0) return [];
  try {
    const saved = await client.linkRows(database.id, row.id, {propertyId, add, remove});
    if (saved) return [saved.row, ...saved.linked];
  } catch (error) {
    // Somebody has made it a one-way property meanwhile.
    if (!(error instanceof RowLinksError) || error.code !== 'not-two-way') throw error;
    return [await client.updateRow(database.id, row.id, {properties: {...row.properties, [propertyId]: after}})];
  }
  return saveOneByOne(client, database.id, end, row, propertyId, before, after);
}

/**
 * For a server that can't save both ends at once. The other ends go first, so that nothing is
 * saved when one of them is refused, and what was saved before a failure is taken back. Only a
 * connection that is lost halfway can still leave one end behind.
 */
async function saveOneByOne(client: DataClient, databaseId: string, end: OtherEnd, row: Row, propertyId: string, before: string[], after: string[]): Promise<DatabaseRow[]> {
  const adds = after.some((id) => !before.includes(id));
  const others = await client.listRows(end.databaseId).catch((error: unknown) => {
    if (adds) throw error;
    return []; // it can't be opened, or is gone: then the links to it can still go
  });
  if (after.some((id) => !before.includes(id) && !others.some((other) => other.id === id))) {
    throw new RowLinksError(404, 'row-not-found', 'a row to link to was not found');
  }
  // Older servers replace all values, so all of them are sent.
  const holding = (rows: Row[], id: string, property: string, links: string[]) => ({
    properties: {...rows.find((one) => one.id === id)?.properties, [property]: links},
  });
  const updates = syncInverseUpdates(row.id, before, after, others, end.propertyId);
  const saved: DatabaseRow[] = [];
  const tried = new Set<string>();
  try {
    for (const {rowId, value} of updates) {
      tried.add(rowId);
      saved.push(await client.updateRow(end.databaseId, rowId, holding(others, rowId, end.propertyId, value)));
    }
  } catch (error) {
    await takeBack();
    throw isRefused(error) ? new RowLinksError(403, 'rows-refused', 'a row at the other end can only be read', 1) : error;
  }
  try {
    // A row can be linked to itself.
    const own = saved.find((one) => one.id === row.id) ?? row;
    return [await client.updateRow(databaseId, row.id, holding([own], row.id, propertyId, after)), ...saved.filter((one) => one.id !== row.id)];
  } catch (error) {
    // Without an answer it can have been saved all the same.
    if (!isRefused(error)) await client.updateRow(databaseId, row.id, holding([row], row.id, propertyId, before)).catch(() => undefined);
    await takeBack();
    throw error;
  }

  async function takeBack(): Promise<void> {
    if (tried.size === 0) return;
    const now = await client.listRows(end.databaseId).catch(() => others);
    for (const {rowId, value} of syncInverseUpdates(row.id, after, before, now, end.propertyId)) {
      if (tried.has(rowId)) await client.updateRow(end.databaseId, rowId, holding(now, rowId, end.propertyId, value)).catch(() => undefined);
    }
  }
}
