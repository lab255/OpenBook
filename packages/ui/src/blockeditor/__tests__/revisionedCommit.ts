import {mergePageContent} from '@openbook/revision-test';
import {emptyPageSnapshot, type StoredPage} from '@book.dev/sdk';

/** Real content-write boundary; store tests also prove transactional serialization
 * and persisted-only reload on both backends. No server model in this adapter. */
export function revisionedCommit(stored: Uint8Array, incoming: Uint8Array): Uint8Array {
  const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
  const prior: StoredPage = {
    id: 'test', name: null, rev: 1, contentEpoch: 1,
    data: {...emptyPageSnapshot(), blockdoc: {update: encode(stored)}},
    properties: {}, parentId: null, databaseId: null, hostedDatabaseId: null,
    deletedAt: null, createdAt: '', updatedAt: '',
  };
  const merged = mergePageContent(prior, {...emptyPageSnapshot(), blockdoc: {update: encode(incoming)}});
  return Uint8Array.from(atob((merged.blockdoc as {update: string}).update), c => c.charCodeAt(0));
}
