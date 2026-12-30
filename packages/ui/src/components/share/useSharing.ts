import {useCallback, useEffect, useRef, useState} from 'react';
import type {AclLevel, EffectiveVisibility, InstanceInfo, Member, PageAcl, PageSharing, PageVisibility, PageVisibilitySettings, StoredPage} from '@book.dev/sdk';
import {useData} from '@/data';
import type {TKey} from '@/i18n';
import {effectiveScope} from '@/lib/sharePages';

/** A line that people can use for whatever the client says went wrong. */
export function shareErrorKey(e: unknown): TKey {
  const raw = e instanceof Error ? e.message : String(e);
  if (/failed to fetch|networkerror|load failed|fetch failed/i.test(raw)) return 'share.error.network';
  if (/\b40[13]\b|forbidden|unauthor/i.test(raw)) return 'share.error.forbidden';
  if (/\b404\b|not found/i.test(raw)) return 'share.error.notFound';
  if (/\b409\b/.test(raw)) return 'sharePage.changed';
  return 'share.error.generic';
}

export interface SharingState {
  info: InstanceInfo;
  settings: PageVisibilitySettings;
  /** The people added to the page, or null for somebody who isn't told. */
  grants: PageAcl[] | null;
  /** What sharing takes in. Null for somebody who can't share the page, and on an older server. */
  sharing: PageSharing | null;
  /** Null if they aren't known. The dialog then says less. */
  members: Member[] | null;
}

/** `lost`: whoever asks could open the page before, and can't any more. */
export type Loaded = {is: 'ok'; state: SharingState} | {is: 'lost'} | {is: 'failed'};

/** Who can open the page while it has no setting of its own. */
export const usualAccess = ({info, settings}: Pick<SharingState, 'info' | 'settings'>): EffectiveVisibility =>
  effectiveScope('inherit', settings, info.defaultVisibility ?? 'members')!;

const says = (status: number, e: unknown): boolean => new RegExp(`\\b${status}\\b`).test(String(e));

/**
 * What is known about sharing one page, and every change to it. All of it is read together, and
 * again after each change and when `address` is another one: turning it on can give the library
 * an owner. If any part that says who has access can't be read, none of it counts.
 */
export function useSharing(pageId: string, canManage: boolean, address: string | null) {
  const client = useData();
  const [now, setNow] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState<StoredPage | null>(null);
  /** Only the last answer counts, whichever comes last. */
  const turn = useRef(0);
  const opened = useRef(false);

  const load = useCallback(async (): Promise<Loaded> => {
    const mine = ++turn.current;
    const [settings, rest] = await Promise.allSettled([
      (async () => client.getPageVisibility(pageId))(),
      (async () => Promise.all([
        client.getInstanceInfo(),
        // Whoever can only read the page isn't told, which is no failure.
        canManage ? client.listPageAcl(pageId) : (async () => client.listPageAcl(pageId))().catch(() => null),
        canManage ? client.getPageSharing(pageId).catch((e: unknown) => {
          if (says(404, e)) return null; // an older server
          throw e;
        }) : null,
        canManage ? (async () => client.listMembers())().catch(() => null) : null,
      ]))(),
    ]);
    const next: Loaded = settings.status === 'rejected' ? {is: opened.current && (says(403, settings.reason) || says(404, settings.reason)) ? 'lost' : 'failed'}
      : rest.status === 'rejected' ? {is: 'failed'}
        : {is: 'ok', state: {settings: settings.value ?? {visibility: 'inherit', listed: true}, info: rest.value[0], grants: rest.value[1], sharing: rest.value[2], members: rest.value[3]}};
    if (next.is === 'ok') opened.current = true;
    if (mine === turn.current) setNow(next);
    return next;
  }, [canManage, client, pageId]);

  useEffect(() => {void load();}, [address, load]);
  useEffect(() => {
    let live = true;
    // For its name and its forms.
    void (async () => client.getPage(pageId))().then((value) => {if (live) setPage(value);}, () => {});
    return () => {live = false;};
  }, [client, pageId]);

  /** Runs one change and loads again. Says what went wrong, and what holds now. */
  const change = useCallback(async (make: () => Promise<unknown>): Promise<{error: TKey | null; now: Loaded}> => {
    setBusy(true);
    let error: TKey | null = null;
    try {
      await make();
    } catch (e) {
      error = shareErrorKey(e);
    }
    const after = await load();
    setBusy(false);
    return {error, now: after};
  }, [load]);

  return {
    now, busy, page, load,
    /** `usual` is who can open the page without a setting of its own, as it is shown. */
    setScope: (visibility: PageVisibility, under: boolean, usual: EffectiveVisibility) => change(async () => {
      if (visibility === 'inherit') {
        // The server compares as well, but an older one doesn't.
        const [info, settings] = await Promise.all([client.getInstanceInfo(), client.getPageVisibility(pageId)]);
        if (settings && usualAccess({info, settings}) !== usual) throw new Error('409');
      }
      await client.setPageVisibility(pageId, {visibility, ...(under ? {under: true} : {}), ...(visibility === 'inherit' ? {usual} : {})});
    }),
    setListed: (listed: boolean) => change(() => client.setPageVisibility(pageId, {listed})),
    setPages: (update: {underForAll: boolean} | {ownAccess: true}) => change(() => client.setPageVisibility(pageId, update)),
    /** Puts the page back with the pages above it, if that still lets in who `shown` says. */
    join: (shown: SharingState) => change(async () => {
      const lets = ({info, settings, sharing}: Pick<SharingState, 'info' | 'settings' | 'sharing'>) => ({
        usual: effectiveScope(settings.visibility, {...settings, ownAccess: false}, info.defaultVisibility ?? 'members')!,
        reach: sharing?.apartFrom ?? {names: [], more: 0},
      });
      const seen = lets(shown);
      // The server compares as well, but an older one doesn't.
      const [info, settings, sharing] = await Promise.all([client.getInstanceInfo(), client.getPageVisibility(pageId), client.getPageSharing(pageId)]);
      if (settings && JSON.stringify(lets({info, settings, sharing})) !== JSON.stringify(seen)) throw new Error('409');
      await client.setPageVisibility(pageId, {ownAccess: false, ...seen});
    }),
    addPerson: (invitee: string, level: AclLevel, under?: boolean) => change(() => client.sharePage(pageId, invitee, level, ...(under === undefined ? [] : [under]))),
    removePerson: ({subject, email}: PageAcl) => change(() => client.unsharePage(pageId, email ? {email} : {subject: subject ?? ''})),
    stop: () => change(() => client.stopSharing(pageId)),
  };
}
