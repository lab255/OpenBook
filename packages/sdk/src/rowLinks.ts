import type {DatabaseRow} from './database.js';

/** The most row ids in one {@link RowLinksInput}. */
export const ROW_LINKS_MAX = 500;

/** Rows to link to, and to unlink from, in a two-way `relation` or `dependency`. */
export interface RowLinksInput {
  propertyId: string;
  add?: string[];
  remove?: string[];
}

/** What was saved: the row, and those at the other end that changed. */
export interface RowLinksResult {
  row: DatabaseRow;
  linked: DatabaseRow[];
}

/**
 * Why no link was saved, at either end.
 * - `row-not-found`: a row to link to isn't there, or can't be opened by who asks.
 * - `rows-refused`: `rows` of the rows at the other end can be opened, but not changed.
 * - `not-two-way`: the property has no other end.
 */
export type RowLinksRefusal = 'row-not-found' | 'rows-refused' | 'not-two-way';

export class RowLinksError extends Error {
  constructor(readonly status: 400 | 403 | 404, readonly code: RowLinksRefusal, message: string, readonly rows?: number) {
    super(message);
    this.name = 'RowLinksError';
  }
}
