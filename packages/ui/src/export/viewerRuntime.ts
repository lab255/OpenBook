import type {LibrarySnapshot} from '@book.dev/sdk';
import {pageUsesExpressions, standaloneRuntime} from '@book.dev/sdk/viewer-runtime';
import {decodeSnapshot, docToJSON, type BlockDocSnapshot} from '../blockeditor/model';

function folderUsesExpressions({pages}: LibrarySnapshot): boolean {
  return pages.some(({data}) => pageUsesExpressions(data, () => {
    const doc = decodeSnapshot(data.blockdoc as BlockDocSnapshot);
    try {
      return docToJSON(doc);
    } finally {
      doc.destroy();
    }
  }));
}

// Load the 25 KB reader only for folders that need it. Keep the synchronous
// form for callers that already have the source, including offline fixtures.
export function folderRuntime(snapshot: LibrarySnapshot, viewer: string, source: string): string;
export function folderRuntime(snapshot: LibrarySnapshot, viewer: string): string | Promise<string>;
export function folderRuntime(snapshot: LibrarySnapshot, viewer: string, source?: string): string | Promise<string> {
  if (!folderUsesExpressions(snapshot)) return viewer;
  if (source !== undefined) return standaloneRuntime(viewer, source);
  return import('./safeExpressionRuntime.js?raw').then(reader => standaloneRuntime(viewer, reader.default));
}
