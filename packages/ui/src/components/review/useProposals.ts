import {useCallback, useEffect, useState} from 'react';
import type {StoredProposal} from '@book.dev/sdk';
import {useData} from '@/data';
import {pingReviewData, subscribeReviewData} from '@/lib/reviewPane';

/**
 * New pages, rows and databases that wait at a page. The library makes what is accepted, so
 * nothing here knows how. Empty for anybody who couldn't accept them.
 */
export function useProposals(pageId: string | null) {
  const client = useData();
  const [found, setFound] = useState<{pageId: string; proposals: StoredProposal[]} | null>(null);

  const reload = useCallback(async (): Promise<void> => {
    if (!pageId) return;
    try {
      const {proposals} = await client.listProposals(pageId);
      setFound({pageId, proposals});
    } catch {
      // A library from before there were proposals, or one that is only shown here.
      setFound({pageId, proposals: []});
    }
  }, [client, pageId]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => subscribeReviewData(() => void reload()), [reload]);

  const settle = async <T,>(run: Promise<T>): Promise<T> => {
    try {
      return await run;
    } finally {
      // Also when it was refused: then something about it has changed.
      pingReviewData();
    }
  };
  return {
    // Those of another page are gone at once, not when the answer comes.
    proposals: found && found.pageId === pageId ? found.proposals : [],
    /** The id of the page that was made. */
    accept: async ({id, fingerprint}: StoredProposal) => (await settle(client.acceptProposal(id, fingerprint ?? ''))).pageId,
    reject: ({id}: StoredProposal) => settle(client.rejectProposal(id)),
    show: (id: string) => client.getProposal(id),
  };
}
