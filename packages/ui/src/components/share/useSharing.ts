import {useCallback, useEffect, useRef, useState} from 'react';
import type {AclLevel, EffectiveVisibility, InstanceInfo, Member, PageAcl, PageSharing, PageVisibility, PageVisibilitySettings, StoredPage} from '@book.dev/sdk';
import {useData} from '@/data';
import type {TKey} from '@/i18n';

/** A line that people can use for whatever the client says went wrong. */
export function shareErrorKey(e: unknown): TKey {
  const raw = e instanceof Error ? e.message : String(e);
  if (/failed to fetch|networkerror|load failed|fetch failed/i.test(raw)) return 'share.error.network';
  if (/\b40[13]\b|forbidden|unauthor/i.test(raw)) return 'share.error.forbidden';
  if (/\b404\b|not found/i.test(raw)) return 'share.error.notFound';
  return 'share.error.generic';
}

export interface SharingState {
  settings: PageVisibilitySettings;
  /** The people added to the page, or null for somebody who may not see them. */
  grants: PageAcl[] | null;
  /** What sharing takes in. Null for somebody who can't share the page, and on an older server. */
  sharing: PageSharing | null;
}

/** What is known about sharing one page, and every change to it. Loaded again after each. */
export function useSharing(pageId: string, canManage: boolean) {
  const client = useData();
  const [state, setState] = useState<SharingState | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<StoredPage | null>(null);
  const [info, setInfo] = useState<InstanceInfo | null>(null);
  const [members, setMembers] = useState<Member[] | null>(null);
  /** Only the last answer counts, whichever comes last. */
  const turn = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++turn.current;
    const own = <T,>(load: () => Promise<T>): Promise<T | null> => (async () => load())().catch(() => null);
    try {
      const [settings, grants, sharing] = await Promise.all([
        client.getPageVisibility(pageId), own(() => client.listPageAcl(pageId)), canManage ? own(() => client.getPageSharing(pageId)) : null,
      ]);
      if (mine === turn.current) {
        setState({settings: settings ?? {visibility: 'inherit', listed: true}, grants, sharing: grants && sharing});
        setFailed(false);
      }
    } catch {
      if (mine === turn.current) setFailed(true);
    }
  }, [canManage, client, pageId]);

  useEffect(() => {
    let live = true;
    void refresh();
    // The dialog works without any of these; it then says less.
    const load = <T,>(get: () => Promise<T>, set: (value: T) => void) => void (async () => get())().then((value) => {if (live) set(value);}, () => {});
    load(() => client.getPage(pageId), setPage);
    load(() => client.getInstanceInfo(), setInfo);
    if (canManage) load(() => client.listMembers(), setMembers);
    return () => {live = false;};
  }, [canManage, client, pageId, refresh]);

  /** Runs one change and loads again. Returns what went wrong. */
  const change = useCallback(async (make: () => Promise<unknown>): Promise<TKey | null> => {
    setBusy(true);
    try {
      await make();
      return null;
    } catch (e) {
      return shareErrorKey(e);
    } finally {
      await refresh();
      setBusy(false);
    }
  }, [refresh]);

  return {
    state, failed, busy, page, info, members,
    setScope: (visibility: PageVisibility, under: boolean) => change(() => client.setPageVisibility(pageId, {visibility, ...(under ? {under: true} : {})})),
    setListed: (listed: boolean) => change(() => client.setPageVisibility(pageId, {listed})),
    setPages: (update: {underForAll: boolean} | {ownAccess: boolean}) => change(() => client.setPageVisibility(pageId, update)),
    addPerson: (invitee: string, level: AclLevel, under?: boolean) => change(() => client.sharePage(pageId, invitee, level, ...(under === undefined ? [] : [under]))),
    removePerson: ({subject, email}: PageAcl) => change(() => client.unsharePage(pageId, email ? {email} : {subject: subject ?? ''})),
    stop: () => change(() => client.stopSharing(pageId)),
  };
}

export const libraryDefault = (info: InstanceInfo | null): EffectiveVisibility | null => info && (info.defaultVisibility ?? null);
