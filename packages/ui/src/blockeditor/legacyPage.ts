import type * as Y from 'yjs';
import type {PageSnapshot, StoredPage} from '@book.dev/sdk';
import {createSeededDoc, migrateLegacyBlocks} from './model';

type LegacyBlocks = Parameters<typeof migrateLegacyBlocks>[0];

/**
 * The document of a page that is still stored in the old format. Everyone who converts the
 * same page gets the same document, so an open editor and an accepted suggestion merge.
 */
export async function openLegacyPage(pageId: string, data: PageSnapshot | null | undefined, getPage: (id: string) => Promise<StoredPage | null>): Promise<Y.Doc> {
  const legacy = (data?.editorjs as {blocks?: LegacyBlocks} | undefined)?.blocks ?? [];
  // Resolve linked-page titles first so subpage/database blocks migrate
  // into mentions that carry their real names.
  const linkedIds = [...new Set(legacy.filter((b) => b.type === 'subpage' || b.type === 'database').map((b) => b.data?.pageId).filter((v): v is string => typeof v === 'string'))];
  const pageLabels = new Map<string, string>();
  await Promise.all(
    linkedIds.map(async (linkId) => {
      const linked = await getPage(linkId).catch(() => null);
      if (linked?.name) pageLabels.set(linkId, linked.name);
    }),
  );
  // The reactive context (cell values + the name index) rides along so
  // sliders keep their live values and expr sources resolve to names.
  return createSeededDoc(migrateLegacyBlocks(legacy, {values: data?.values, names: data?.names, pageLabels}), `mig-${pageId}`);
}
