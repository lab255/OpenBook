import * as Y from 'yjs';
import {PageRevisionConflictError, type DataClient, type StoredPage} from '@book.dev/sdk';
import {openLegacyPage} from '@/blockeditor/legacyPage';
import {decodeSnapshot, encodeSnapshot, type BlockDocSnapshot} from '@/blockeditor/model';
import {t} from '@/i18n';

export type StoredPageClient = Pick<DataClient, 'getPage' | 'savePage' | 'applyPageUpdate'>;

/**
 * A page in the old format is converted before it is changed, as opening it does. Once a
 * page has a block document, that is all it shows: starting from an empty one would put
 * everything written before out of sight.
 */
const inOldFormat = (page: StoredPage): boolean => !page.data.blockdoc;

/** Own the read/mutate/delta cycle. The caller destroys the returned document. */
export async function saveStoredPageUpdate(
  client: StoredPageClient, pageId: string, mutate: (doc: Y.Doc) => void,
  assertStore: () => void = () => {},
): Promise<{doc: Y.Doc; page: StoredPage}> {
  const read = async () => {
    assertStore();
    const page = await client.getPage(pageId);
    assertStore();
    if (!page) throw Object.assign(new Error('page no longer exists'), {status: 404});
    return page;
  };
  for (let attempt = 0; ; attempt++) {
    const page = await read();
    let doc = !__OB_SAFE_EXPORT_VIEWER__ && inOldFormat(page)
      ? await openLegacyPage(page.id, page.data, (id) => client.getPage(id))
      : decodeSnapshot(page.data.blockdoc as BlockDocSnapshot | undefined);
    try {
      if (!__OB_SAFE_EXPORT_VIEWER__) assertStore();
      const converted = !__OB_SAFE_EXPORT_VIEWER__ && inOldFormat(page) ? Y.snapshot(doc) : undefined;
      mutate(doc);
      // Converting gives the blocks new ids. A change meant for an old one finds nothing.
      if (!__OB_SAFE_EXPORT_VIEWER__ && converted && Y.equalSnapshots(converted, Y.snapshot(doc))) throw new Error(t('page.changeNotFound'));
      const storedUpdate = (page.data.blockdoc as BlockDocSnapshot | undefined)?.update;
      if (storedUpdate && client.applyPageUpdate) {
        // Include any placeholder dependencies added by decoding an empty document.
        const sv = Y.encodeStateVectorFromUpdate(Uint8Array.from(atob(storedUpdate), (c) => c.charCodeAt(0)));
        const delta = Y.encodeStateAsUpdate(doc, sv);
        let binary = '';
        for (const byte of delta) binary += String.fromCharCode(byte);
        let applied: boolean;
        try {
          applied = await client.applyPageUpdate(pageId, btoa(binary), doc.clientID);
        } catch (error) {
          assertStore();
          if ((error as {status?: number}).status !== 409 || attempt === 1) throw error;
          doc.destroy();
          continue;
        }
        assertStore();
        if (applied) return {doc, page};
      }
      const latest = await read();
      const merged = !__OB_SAFE_EXPORT_VIEWER__ && inOldFormat(latest)
        ? await openLegacyPage(latest.id, latest.data, (id) => client.getPage(id))
        : decodeSnapshot(latest.data.blockdoc as BlockDocSnapshot | undefined);
      try {
        if (storedUpdate && (__OB_SAFE_EXPORT_VIEWER__ || latest.contentEpoch === page.contentEpoch) && (latest.data.blockdoc as BlockDocSnapshot | undefined)?.update) {
          Y.applyUpdate(merged, Y.encodeStateAsUpdate(doc));
        } else {
          // JSON projections rebuild identities: replay the edit on the latest projection.
          mutate(merged);
        }
      } catch (error) { merged.destroy(); throw error; }
      doc.destroy();
      doc = merged;
      if (!__OB_SAFE_EXPORT_VIEWER__) assertStore();
      await client.savePage({id: pageId, name: latest.name, ...(__OB_SAFE_EXPORT_VIEWER__ ? {} : {expectedRev: latest.rev}), data: {...latest.data, editor: 'blocks', blockdoc: encodeSnapshot(doc)}});
      assertStore();
      return {doc, page: storedUpdate ? latest : page};
    } catch (error) {
      doc.destroy();
      if (!__OB_SAFE_EXPORT_VIEWER__ && error instanceof PageRevisionConflictError && attempt < 2) continue;
      throw error;
    }
  }
}
