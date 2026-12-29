/**
 * Which pages and databases the server keeps for itself: the ledger's, and the
 * AI usage log's. Every rule that protects them asks here, by the id
 * as it is stored.
 *
 * Browser-safe: no Node imports (store.ts runs in both).
 */

import {canonicalId} from '@book.dev/sdk';
import type {Db} from './dbCore';
import type {LedgerIds} from './ledger';

const STORED_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** An id as the database stores it. One that isn't an id comes back as text. */
export function storedId(id: unknown): string {
  const text = String(id); // compared as text, as in the database
  return STORED_ID.test(text) ? text : canonicalId(text) ?? text;
}

/** A few ids, recognised however they are written. */
export class StoredIds {
  private readonly ids: ReadonlySet<string>;

  constructor(...ids: (string | null | undefined)[]) {
    this.ids = new Set(ids.filter((id) => id != null).map(storedId));
  }

  has(id: unknown): boolean {
    return id != null && this.ids.has(storedId(id));
  }
}

/** Some databases the server manages, and the pages that hold them. */
export class ManagedPages {
  constructor(readonly databases: StoredIds, readonly hosts: StoredIds) {}

  static ledger(ids: LedgerIds): ManagedPages {
    return new ManagedPages(
      new StoredIds(ids.accounts, ids.transactions, ids.postings, ids.reconciliations),
      new StoredIds(ids.hostPageId, ...Object.values(ids.hostPages)),
    );
  }

  static usage(ids: {databaseId: string; hostPageId?: string | null}): ManagedPages {
    return new ManagedPages(new StoredIds(ids.databaseId), new StoredIds(ids.hostPageId));
  }

  /** Whether the page is a row of one of the databases now. Inside a
   *  transaction, pass its `tx`: see `isLedgerPageOn` in store.ts. */
  async hasRow(q: Db, pageId: string): Promise<boolean> {
    const rows = await q.query<{database_id: string | null}>('SELECT database_id FROM pages WHERE id = $1', [pageId]);
    return this.databases.has(rows[0]?.database_id);
  }

  /** Whether the page holds one of the databases, or is a row of one. */
  async hasPage(q: Db, pageId: string): Promise<boolean> {
    return this.hosts.has(pageId) || this.hasRow(q, pageId);
  }
}
