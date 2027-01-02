/**
 * Request- and stream-level access enforcement (OB-190; contract
 * `docs/sharing-access-contract-spike-OB-182.md` §1.4 / S4).
 *
 * The decision itself is the pure SDK `authorize()`; the access-aware composition
 * (role, effective visibility, ACL) lives on {@link PageStore}. This module is the
 * thin enforcement skin over those:
 *
 *  - {@link requireAccess} / {@link requireDbAccess} / {@link requireCreate} —
 *    the central default-deny gate every content route calls. `!canRead` ⇒ 404
 *    (hide existence), a writer-only need with `!canWrite` ⇒ 403.
 *  - {@link streamGates} — per-subscriber {@link EventGate}s for the live channels,
 *    so the `PageHub` fan-out filters unreadable pages/rows per subscriber and the
 *    library-wide firehose also excludes undiscoverable page content (S4 / UP-2).
 */

import {HTTPException} from 'hono/http-exception';
import type {Context} from 'hono';
import type {AgentTokenScope, Decision, InstanceConfig, PageSnapshot, Principal} from '@book.dev/sdk';
import type {AppEnv} from './appEnv';
import type {EventGate, ListEvent, LiveEvent, PageEvent, RowsEvent} from './hub';
import {NO_CREATE, requireDecision, UUID_SHAPE, type PageStore} from './store';
import {isAgentApiEnabled} from './agentTokens';
import {agentMayEditDirectly} from './agentWriteGate';
import {documentOnly} from './pageContent';

type Ctx = Context<AppEnv>;

/** What a route needs of a page: read access, or read+write. */
export type AccessNeed = 'read' | 'write';

/** True only for the machine owner over the trusted local transport. */
export function isLocalInstanceOwner(c: Ctx): boolean {
  if (c.get('localOwner')) return true;
  return c.get('principal').verifiedVia === 'local';
}

/**
 * True only for a REAL instance owner: the machine owner over the trusted local
 * transport (the loopback hatch), the in-process `local` principal, or a
 * `jws`-verified identity matching a CLAIMED `ownerSubject`.
 *
 * Unlike the general policy gate, this NEVER falls open on an unclaimed
 * instance. Use it for policy fields whose misuse is dangerous on its own —
 * a filesystem write target, a credential, an exfiltration destination — where
 * "nobody has claimed this instance yet" must mean "nobody may set this",
 * not "anybody may". An owner-minted agent PAT is excluded by the `jws`
 * requirement (AGENT-6 HIGH-1: a PAT carries the owner's subject but must not
 * wield owner authority).
 */
export function isRealInstanceOwner(c: Ctx, config: Pick<InstanceConfig, 'ownerSubject'>): boolean {
  if (isLocalInstanceOwner(c)) return true;
  const principal = c.get('principal');
  return Boolean(
    config.ownerSubject && principal.verifiedVia === 'jws' && principal.subject === config.ownerSubject,
  );
}

/**
 * Gate a host-sensitive mutation to the REAL instance owner. Unlike
 * {@link requireInstanceAdmin}, this never falls through to the legacy guest
 * create policy while the instance is unclaimed: an unclaimed caller must prove
 * it is the machine owner through the trusted local-owner transport (or the
 * in-process `local` principal). On a claimed instance, the pinned JWS owner also
 * passes; roster admins and owner-minted PATs do not.
 */
export async function requireInstanceOwner(c: Ctx, store: PageStore): Promise<void> {
  const config = await store.getInstanceConfig();
  if (isRealInstanceOwner(c, config)) return;
  throw new HTTPException(403, {message: 'only the instance owner can change host-sensitive configuration'});
}

/**
 * The one default-deny gate (contract §1.4). Resolves the request principal's
 * decision on `pageId` and enforces it: a page the caller can't read 404s (hide
 * existence — never reveal that a restricted page exists), and a write need on a
 * readable-but-not-writable page 403s. Returns the {@link Decision} for callers
 * that want the reason. Works for trashed pages and database rows alike (the
 * store's decision reads the row without a `deleted_at` filter).
 */
export async function requireAccess(c: Ctx, store: PageStore, need: AccessNeed, pageId: string): Promise<Decision> {
  const principal = c.get('principal');
  const decided = await store.decidePageAccess(principal, pageId);
  requireDecision(need, decided);
  return decided.decision;
}

/**
 * Gate CREATING a brand-new top-level page (no existing row to authorize). Only a
 * writer at the instance default scope (local-owner / owner / admin) may; a
 * viewer / jws non-member / write-disabled guest 403s.
 */
export async function requireCreate(c: Ctx, store: PageStore): Promise<void> {
  const decision = await store.decideCreateAccess(c.get('principal'));
  if (!decision.canWrite) {
    throw new HTTPException(403, {message: NO_CREATE});
  }
}

/** Gate naming a page as the original of a copy: it has to be one the caller can read. */
export async function requireOriginal(c: Ctx, store: PageStore, {copyOf}: {copyOf?: unknown}): Promise<void> {
  if (copyOf === undefined) return;
  if (typeof copyOf !== 'string' || !UUID_SHAPE.test(copyOf) || !(await store.canReadPage(c.get('principal'), copyOf))) {
    throw new HTTPException(404, {message: 'the page to copy was not found'});
  }
}

/**
 * Is this request from an AUTHENTICATED identity — a fresh-verified JWS user, the
 * in-process loopback owner (`local`), or the trusted local transport (machine
 * owner)? A guest or a lapsed (`unverified`) caller is NOT. Used to fence
 * identity-INFRASTRUCTURE metadata (the AI engine status, the instance owner /
 * trusted-issuer / audience block) off the anonymous surface a claimed,
 * internet-exposable (`published`-scope) instance presents — without touching the
 * content-access model, which stays the sole enforcement of who reads what.
 */
export function isAuthenticatedPrincipal(c: Ctx): boolean {
  if (c.get('localOwner')) return true; // trusted local transport = machine owner
  const via = c.get('principal').verifiedVia;
  return via === 'jws' || via === 'local';
}

/**
 * Gate a READ route to an {@link isAuthenticatedPrincipal}, 401ing an anonymous
 * guest / lapsed caller — BUT keep the legacy single-user (UNCLAIMED, loopback-only
 * by the §2.6 exposure invariant) path open:
 * with no owner claimed there is no remote guest to fence, and the loopback owner
 * must keep reading its own instance. For identity-infrastructure metadata a claimed
 * instance must not hand to anonymous callers (GATE-7).
 */
export async function requireAuthenticatedRead(c: Ctx, store: PageStore): Promise<void> {
  if (isAuthenticatedPrincipal(c)) return;
  const {ownerSubject} = await store.getInstanceConfig();
  if (ownerSubject === undefined) return; // legacy unclaimed → no remote guest to fence
  throw new HTTPException(401, {message: 'sign in to view this on this instance'});
}

/** Whether this caller may use AI, which costs the library's owner money or computing power. */
export const mayUseAi = async (c: Ctx, store: PageStore): Promise<boolean> =>
  isLocalInstanceOwner(c) || store.mayUseAi(c.get('principal'));

/** Gate everything that runs a model: for the owner and members only, whatever guests may do. */
export async function requireAi(c: Ctx, store: PageStore): Promise<void> {
  if (!(await mayUseAi(c, store))) throw new HTTPException(403, {message: 'Only the owner and members of this library can use AI here.'});
}

/**
 * Gate instance ADMINISTRATION (whole-library export/import). Stricter than
 * {@link requireCreate} on a claimed instance — an acl-write member can create
 * pages but must not bulk-exfiltrate (or wholesale-overwrite) pages they can't
 * read — and simultaneously more forgiving to the machine owner: the loopback
 * hatch (`localOwner`) and the in-process `local` principal always pass, so a
 * lapsed account identity never locks the desktop out of its own data.
 *
 * On an UNCLAIMED instance there is no owner/roster to gate by (loopback-only by
 * the §2.6 exposure invariant), so the legacy create-gate floor applies — the
 * single-user local experience is unchanged.
 */
export async function requireInstanceAdmin(c: Ctx, store: PageStore): Promise<void> {
  if (c.get('localOwner')) return; // trusted local transport = machine owner
  const principal = c.get('principal');
  if (principal.verifiedVia === 'local') return; // in-process loopback owner
  const config = await store.getInstanceConfig();
  if (!config.ownerSubject) {
    await requireCreate(c, store);
    return;
  }
  const isOwner = principal.verifiedVia === 'jws' && principal.subject === config.ownerSubject;
  const role = isOwner ? null : await store.resolveMemberRole(principal, config);
  if (isOwner || role === 'admin') return;
  throw new HTTPException(403, {message: 'only the instance owner or an admin can export or import the whole library'});
}

/**
 * Gate instance-wide roster mutations. A claimed owner/admin and the trusted
 * local machine owner may manage members; an unclaimed instance fails closed
 * unless the caller proves local-owner authority. This deliberately differs
 * from {@link requireInstanceAdmin}: import/export retain their legacy
 * unclaimed create-gate fallback, while remote roster mutation never does.
 */
export async function requireRosterMutation(c: Ctx, store: PageStore): Promise<void> {
  if (c.get('localOwner')) return;
  const principal = c.get('principal');
  if (principal.verifiedVia === 'local') return;
  const config = await store.getInstanceConfig();
  if (!config.ownerSubject) {
    throw new HTTPException(403, {message: 'only the local instance owner can manage the roster before claim'});
  }
  const isOwner = principal.verifiedVia === 'jws' && principal.subject === config.ownerSubject;
  const role = isOwner ? null : await store.resolveMemberRole(principal, config);
  if (isOwner || role === 'admin') return;
  throw new HTTPException(403, {message: 'only the instance owner or an admin can manage the roster'});
}

/**
 * Gate a database route on its HOST PAGE's decision (a database inherits the
 * access of the page that hosts it). 404s a missing or unreadable database.
 */
export async function requireDbAccess(c: Ctx, store: PageStore, need: AccessNeed, databaseId: string): Promise<void> {
  const db = await store.getDatabase(databaseId);
  if (!db) throw new HTTPException(404, {message: 'database not found'});
  await requireAccess(c, store, need, db.pageId);
}

/** A PAT stream never treats its connection-time credential as a lasting grant.
 * The durable read covers other processes; the listener closes local streams before
 * revoke returns. Idle remote streams poll at most once a second, and a timer also
 * closes at expiry. Any lookup failure terminates the stream (fail closed).
 */
export function watchAgentStream(
  store: PageStore, principal: Principal, scope: AgentTokenScope | undefined, close: () => void,
): {check: () => Promise<boolean>; dispose: () => void} {
  if (principal.verifiedVia !== 'pat') return {check: async () => true, dispose: () => {}};
  const id = principal.assertion?.kid;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const dispose = () => {
    stopped = true;
    clearTimeout(timer);
    unsubscribe();
  };
  const terminate = () => { dispose(); close(); };
  const unsubscribe = store.onAgentTokenRevoked((revoked) => { if (revoked === id) terminate(); });
  const check = async (): Promise<boolean> => {
    if (stopped) return false;
    try {
      const row = id ? await store.getStreamAgentToken(id) : null;
      const expires = row?.expiresAt ? new Date(row.expiresAt).getTime() : Infinity;
      if (!row || row.revoked || expires <= Date.now() || row.subject !== principal.subject
        || row.issuer !== principal.issuer || (scope !== undefined && row.scope !== scope)
        || !(await isAgentApiEnabled(store))) {
        terminate();
        return false;
      }
      if (stopped) return false;
      clearTimeout(timer);
      timer = setTimeout(() => { void check(); }, Math.max(1, Math.min(1000, expires - Date.now())));
      timer.unref?.();
      return true;
    } catch {
      terminate();
      return false;
    }
  };
  return {check, dispose};
}

/**
 * Whether the caller can change this page itself. An agent that may only read, or only suggest
 * changes, can't. What a page doesn't show is only for those who can: see {@link readableAs}.
 */
export async function canEditPage(
  store: PageStore, principal: Principal, scope: AgentTokenScope | undefined, pageId: string,
  canWrite: (id: string) => Promise<boolean> = async (id) => (await store.decidePageAccess(principal, id)).decision.canWrite,
): Promise<boolean> {
  if (principal.verifiedVia === 'pat' && (scope !== 'write' || !(await agentMayEditDirectly(store, pageId)))) return false;
  return canWrite(pageId);
}

/** A page, or a version of one, with what this caller may see of it. */
export async function readableAs<T extends {data: PageSnapshot}>(content: T, canEdit: () => Promise<boolean>): Promise<T> {
  const data = documentOnly(content.data);
  return data === content.data || await canEdit() ? content : {...content, data};
}

/**
 * Per-subscriber {@link EventGate}s for the live channels (S4). Each filters an
 * outbound event against the connection's principal: list/firehose frames drop
 * unreadable or undiscoverable pages/rows; a per-page/per-db event is dropped when
 * direct read access is lost (the stream simply stops emitting — "never emits").
 * A per-page `deleted` tombstone carries no content, so it always passes to the
 * editor that deliberately opened that read-gated stream. On the library-wide
 * firehose, even tombstones are discovery-gated because their ids disclose an
 * unlisted page's existence (UP-2).
 */
export function streamGates(store: PageStore, principal: Principal, credentialCheck: () => Promise<boolean> = async () => true, scope?: AgentTokenScope): {
  list: EventGate<ListEvent>;
  page: EventGate<PageEvent>;
  live: EventGate<LiveEvent>;
  rowsFor: (databaseId: string) => EventGate<RowsEvent>;
} {
  // Per-connection read-gate cache (Collab T1). A live collab session fans out a
  // `yupdate` per keystroke-batch; re-running `canReadPage` (a DB read) on every
  // frame, for every subscriber, is the firehose's hot cost. Cache the per-page
  // read decision for this connection and re-evaluate ONLY when the store's access
  // epoch advances — bumped by every visibility / ACL / policy / membership / page
  // delete-restore mutation. So a permission change takes effect on the very next
  // frame, while steady-state collaboration pays one decision per page, not per
  // frame. Coarse-but-safe: an epoch bump clears the whole cache (never stale-allow).
  const readCache = new Map<string, boolean>();
  const listCache = new Map<string, boolean>();
  const writeCache = new Map<string, boolean>();
  let cacheGen = store.accessGeneration();
  const pageDecisionCached = async (
    cache: Map<string, boolean>,
    pageId: string,
    decide: (id: string) => Promise<boolean>,
  ): Promise<boolean> => {
    const gen = store.accessGeneration();
    if (gen !== cacheGen) {
      readCache.clear();
      listCache.clear();
      writeCache.clear();
      cacheGen = gen;
    }
    const hit = cache.get(pageId);
    if (hit !== undefined) return hit;
    const can = await decide(pageId);
    cache.set(pageId, can);
    return can;
  };
  const canReadPageCached = (pageId: string): Promise<boolean> =>
    pageDecisionCached(readCache, pageId, (id) => store.canReadPage(principal, id));
  // The multiplexed firehose is itself a whole-library discovery surface. A
  // non-listing-privileged reader may still open an unlisted page by URL, but its
  // snapshots, collaboration frames, presence and tombstone must never ride the
  // global channel. `canListPage` preserves owner/admin/PAT exemptions while also
  // retaining the ordinary read gate for them.
  const canListPageCached = (pageId: string): Promise<boolean> =>
    pageDecisionCached(listCache, pageId, (id) => store.canListPage(principal, id));

  const pageEvent = async <E extends PageEvent & {type: 'page'}>(event: E): Promise<E> => ({
    ...event,
    page: await readableAs(event.page, () => canEditPage(store, principal, scope, event.page.id, (pageId) =>
      pageDecisionCached(writeCache, pageId, async (id) => (await store.decidePageAccess(principal, id)).decision.canWrite))),
  });

  const guard = <E>(gate: EventGate<E>): EventGate<E> => async (event) => {
    if (!(await credentialCheck())) return null;
    const result = await gate(event);
    return (await credentialCheck()) ? result : null;
  };
  return {
    list: guard<ListEvent>(async (event) => ({type: 'list', pages: await store.filterReadablePages(principal, event.pages)})),
    page: guard<PageEvent>(async (event) =>
      event.type === 'deleted' ? event : (await canReadPageCached(event.page.id)) ? pageEvent(event) : null),
    rowsFor: (databaseId) => guard<RowsEvent>(async (event) =>
      (await store.canReadDatabase(principal, databaseId))
        ? {type: 'rows', rows: await store.filterReadableRows(principal, event.rows)}
        : null),
    live: guard<LiveEvent>(async (event) => {
      switch (event.type) {
      case 'list':
        return {type: 'list', pages: await store.filterReadablePages(principal, event.pages)};
      case 'deleted':
        // The page is in the trash by now. Those who had it open must still hear that it went.
        return (await store.canListPage(principal, event.id, undefined, true)) ? event : null;
      case 'page':
        return (await canListPageCached(event.page.id)) ? pageEvent(event) : null;
      case 'rows':
        return (await store.canReadDatabase(principal, event.databaseId))
          ? {type: 'rows', databaseId: event.databaseId, rows: await store.filterReadableRows(principal, event.rows)}
          : null;
      case 'yupdate':
        // An incremental update rides the same firehose discovery gate as a full
        // `page` snapshot (and shares the cache), so the relay cannot reveal an
        // unlisted page to every connected reader.
        return (await canListPageCached(event.pageId)) ? event : null;
      case 'awareness':
        // Presence rides the SAME firehose discovery gate (Collab T4 / UP-2):
        // viewers of listed pages still appear, while an unlisted page's presence
        // cannot disclose that page to unrelated firehose subscribers.
        return (await canListPageCached(event.pageId)) ? event : null;
      case 'access':
        // An agent asks each time it writes. A visitor to somebody's library never gets to.
        if (principal.verifiedVia === 'pat') return null;
        return principal.kind !== 'guest' || (await store.getInstanceConfig()).ownerSubject === undefined ? event : null;
      }
    }),
  };
}
