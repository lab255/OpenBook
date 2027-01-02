import {destroysPageContent, patchPageContent, mergePageContent, samePageContent, containsHistoryClient, bringsOtherConversion, documentOnly, hidesOlderText, losesOlderText, olderTextDecided, type MergeEvidence} from './pageContent';
import {canonicalImportContent, materializePageSeed, normalizePageJsonIds} from './pageSeed';
import {API, type BlockChange, type DatabaseConflict, PageRevisionConflictError, webSourceNote, webSourceRefusal, webSourceSaveRefusal} from '@book.dev/sdk';
import {refreshProjection} from './projectionRefresh';
import {dependentChildren, dependencyTransaction} from './pageDependencies';
import {PageTrashedError, TrashOperationBlockedError, type TrashPurgeResult} from '@book.dev/sdk';
import * as Y from 'yjs';
import {encodeServerBlockDoc} from './collabPersist';
import {HTTPException} from 'hono/http-exception';
import {randomUUID} from './uuid';
import type {
  AccessCtx,
  AclLevel,
  AgentEditsPolicy,
  AgentTokenMeta,
  AgentTokenScope,
  AgentWebEntry,
  AgentWebLog,
  BackupAsset,
  BackupConfig,
  BackupPageAccess,
  BackupPageAcl,
  BackupRestoreDiagnostic,
  BackupSkippedItem,
  AuthoredIdentity,
  CommentInput,
  CommentRun,
  DatabaseFormSubmissionMarker,
  DatabaseInput,
  DatabaseRow,
  DatabaseSchema,
  DatabaseUpdate,
  ImportRequest,
  ImportResult,
  LedgerBackupSection,
  LedgerRestoreOutcome,
  LibraryBackup,
  EffectiveRole,
  InstanceConfig,
  Member,
  MemberRole,
  MemberSource,
  MemberStatus,
  PageAcl,
  PageInput,
  PageMeta,
  PageSnapshot,
  PageVersionMeta,
  PageVisibility,
  PageVisibilitySettings,
  PageVisibilityUpdate,
  StoredPageVersion,
  Principal,
  RowInput,
  StoredComment,
  StoredDatabase,
  RowLinksInput,
  RowLinksResult,
  StoredEdit,
  StoredPage,
  StoredSuggestion,
  SuggestionInput,
  SuggestionStatus,
  SuggestionTarget,
  SuggestionUpdate,
  TrustedIssuerConfig,
  VerifiedVia,
} from '@book.dev/sdk';
import {AGENT_EDITS_POLICIES, authorize, BACKUP_VERSION, dateStart, DEFAULT_ACCOUNT_URL, DEFAULT_BACKUP_CONFIG, emptyPageSnapshot, extractMentionIds, extractPropertyReferenceIds, FORM_SUBMISSION_PROPERTY_ID, FULLWIDTH_PROPERTY_ID, guestPrincipal, hasOwnAccess, isEmailAuthoritative, latestSnapshotAuthor, PAGE_VISIBILITIES, parseDay, projectExports, propertiesReferencePage, remapBundle, resolveAgentEdits, resolveAutoExpiry, stampSnapshotAuthors, stampSnapshotAuthorsPerBlock, stampSnapshotMtimes, verifiedSubject, type AccessOpenPage, type AccessPageRef, type AccessSummary, type AgentEditsMode, type Decision, type EffectiveVisibility, type PageGraph, type PageGraphEdge, type PluginPackage, type StoredPlugin, VERIFICATION_PROPERTY_ID, type PageMoveAccess, type PageSharing, asksForNewDatabase, snapshotBlocks} from '@book.dev/sdk';
import {LedgerError, LEDGER_AUDIT_ACTIONS, ASSET_MIMES, DEFAULT_MAX_ASSET_BYTES, canonicalLedgerJson, ledgerAuditEventHash, ledgerRestorePayloadContent, verifyLedgerAuditChain} from '@book.dev/sdk';
import {compareSemver, isSemver} from '@book.dev/sdk';
import {canonicalId, ROW_LINKS_MAX, RowLinksError, suggestedRow, suggestionFit, WEB_PAGE_LIMITS} from '@book.dev/sdk';
import {askerOf, assistantFor, emailKeyFor, emailKeyOf, isVisitor, namedAs, reviewAuthor, type Account, type Asker} from './authorship';
import {authoredSubject} from './agentWriteGate';
import {AbleOidcError} from './ableOidcError';
import type {Db} from './dbCore';
import {claimDevices, Devices, endingWith, withoutDevice} from './devices';
import {INDEXABLE_PAGES_SQL, type IndexablePage} from './ai/search';
import {isAgentApiEnabled, type AgentTokenRow} from './agentTokens';
import {
  accessOfAll, accessWithin, applyPatches, changeSharing, keepImportClosed, keepTrashClosed, keptAlone, keptUnder, othersLose, settingsTried, lockAccessTree, moveSignature, planMove, readAccessNodes, sharingUnder, stopEnds, underAfter,
  childrenOf, type AccessNodes, type MovePlan, type StoredAccessNode,
} from './accessTree';
import {Proposals, proposedSchema, type Place, type ProposedPage} from './proposals';
import {accessAt, foldAccess, handsOn, keepClosed, lowerLevel, opensToVisitors, perKey, perList, settingOfCopy, standsAlone, unshared, type AccessNode, type Anyway, type PageAccess} from './pageAccess';
import {runMigrations} from './migrations';
import {mirrorImportDecision} from './mirrorDecision';
import {LEDGER_AUDIT_CHAIN_LOCK, LEDGER_DB_SETTING_KEY, LEDGER_ENTRY_SEQ_SETTING_KEY, LEDGER_PERIODS_SETTING_KEY, LedgerStore, type LedgerIds} from './ledger';
import {ManagedPages} from './managedPages';
import {policyFrom, requireAccountServiceAsIs, requireOwnersServiceAsIs, requireOwnKeyAsIs, withOwnKey} from './signInServices';
import {verifyLedger, type LedgerVerifyReport} from './ledgerVerify';
import {deleteUnusedAssets, type UnusedAssets} from './unusedAssets';

/**
 * The `settings` key holding `{databaseId, hostPageId}` for the server-managed AI
 * usage DB (C1). Mirrors `USAGE_DB_KEY` in `./ai/usage`, duplicated here on purpose:
 * `store.ts` is bundled into `@book.dev/server/browser` (which must carry NO Node
 * imports), and `./ai/usage` transitively pulls in `./ai/providers` → `node:*`. The
 * import-overwrite guard test keeps the two literals in sync.
 */
const USAGE_DB_SETTING_KEY = 'aiUsageDb';
const DATABASE_FORM_MARKER_VIEW_KEY = 'submittedViaViewId' satisfies keyof DatabaseFormSubmissionMarker;
const MAX_ABLE_OIDC_STATES = 5000;

/**
 * Thrown by {@link PageStore.putAsset} when storing a NEW asset would push the
 * instance's total asset bytes past the configured storage budget (Assets A6).
 * A byte-identical re-upload of already-stored content never throws — it adds no
 * bytes (content-addressed dedup). The upload route maps this to a friendly 507
 * (Insufficient Storage). Carries the numbers for a useful message/log.
 */
/**
 * Thrown by {@link PageStore.upsertPlugin} when an install would replace a
 * newer installed version of the same plugin (OB-641). Downgrades roll back
 * security fixes, so they require an explicit `allowDowngrade`; the plugin
 * route maps this to a 409.
 */
export class PluginDowngradeError extends Error {
  constructor(
    readonly pluginId: string,
    readonly installed: string,
    readonly incoming: string,
  ) {
    super(
      `refusing to downgrade plugin "${pluginId}" from v${installed} to v${incoming} — ` +
        're-install with allowDowngrade if this is deliberate',
    );
    this.name = 'PluginDowngradeError';
  }
}

export class AssetBudgetError extends Error {
  constructor(
    readonly currentBytes: number,
    readonly assetBytes: number,
    readonly budgetBytes: number,
  ) {
    super(
      `asset storage budget exceeded: storing ${assetBytes} more byte(s) would exceed the ` +
        `${budgetBytes}-byte budget (currently ${currentBytes} byte(s) stored)`,
    );
    this.name = 'AssetBudgetError';
  }
}

/** A staged upload would exceed the durable 50 MiB budget for one form. */
export class FormAssetBudgetError extends Error {
  constructor(
    readonly currentBytes: number,
    readonly assetBytes: number,
    readonly budgetBytes: number,
  ) {
    super(
      `form asset budget exceeded: storing ${assetBytes} more byte(s) would exceed the ` +
        `${budgetBytes}-byte budget (currently ${currentBytes} byte(s) accounted)`,
    );
    this.name = 'FormAssetBudgetError';
  }
}

export interface StagedFormUpload {
  token: string;
  assetId: string;
  fieldId: string;
  name: string;
  size: number;
  consumedBy: string | null;
}

class FormUploadClaimError extends Error {}

/** A malformed, incomplete, or unsupported backup envelope. */
export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupFormatError';
  }
}

/** Raw row shape returned by the database. */
interface PageRow {
  id: string;
  rev?: number | string;
  content_epoch?: number | string;
  name: string | null;
  // JSONB comes back parsed (object) from some drivers and as a string from
  // others (e.g. over the wire), so accept both.
  data?: PageSnapshot | string | null;
  database_id?: string | null;
  parent_id?: string | null;
  properties?: Record<string, unknown> | string | null;
  // Populated by a LEFT JOIN onto `databases` — the database this page hosts.
  hosted_database_id?: string | null;
  // Projected from `properties->>'sys_icon'` by the meta queries (PageMeta only).
  icon?: string | null;
  // Computed by the page list ({@link IS_EMPTY_PAGE}).
  empty?: boolean;
  // Sibling sort key; selected by full page fetches so exports carry it (LGR-15).
  position?: number | string | null;
  // Stored access posture; selected only by the v3 manifest query.
  visibility?: string | null;
  listed?: boolean | null;
  agent_edits?: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  // Set when the page is in the trash (soft-deleted); null for live pages.
  deleted_at?: Date | string | null;
}

export class DatabaseRevisionConflictError extends Error {
  readonly status = 409;
  readonly kind = 'conflict';
  readonly code = 'rev-conflict';
  readonly retryable = false;
  readonly details: DatabaseConflict;

  constructor(current: StoredDatabase & {rev: number}, expectedRev: number) {
    super('Database setup changed since this edit started.');
    const {id} = current;
    this.details = {
      error: this.message, code: this.code, retryable: false, entity: {kind: 'database', id},
      expectedRev, currentRev: current.rev, current,
      links: {self: API.database(id), versionHistory: null},
    };
  }
}

export class InvalidDatabaseRevisionError extends Error {
  readonly status = 400;
  readonly code = 'invalid-input';
}

/** Raw row shape for the `databases` table. */
interface DatabaseRowRecord {
  rev: string | number;
  id: string;
  page_id: string;
  name: string | null;
  schema?: DatabaseSchema | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

const EMPTY_SNAPSHOT: PageSnapshot = {editorjs: {blocks: []}, values: [], names: []};
const EMPTY_SCHEMA: DatabaseSchema = {properties: [], views: []};

/**
 * PVH-1: minimum gap (seconds) between captured page versions. A save that
 * changes `data` within this window of the page's newest existing version is
 * COALESCED — it updates the page but writes no new version — so the 600ms
 * collab saver and typing bursts can't spam one row per keystroke-burst. This
 * bounds write-amplification on the autovacuum-less embedded store (OB-164).
 * 45s is a deliberate middle ground: fine-grained enough to keep a useful undo
 * trail, coarse enough that a burst of edits collapses to a single snapshot.
 */
export const PAGE_VERSION_COALESCE_SECONDS = 45;

/**
 * PVH-2: retention for captured page versions, pruned by the periodic sweep (NOT
 * on the hot save path — PGlite has no autovacuum, so per-save deletes would only
 * add write-amp; OB-164). The capture side coalesces to ≤1 version/45s, but a
 * long-lived page still accumulates unboundedly, so the sweep bounds each page's
 * history by TWO limits applied together:
 *   • keep-N ({@link PAGE_VERSION_KEEP}): retain only the newest N versions.
 *   • max-age ({@link PAGE_VERSION_MAX_AGE_MS}): drop versions older than this.
 * with a floor ({@link PAGE_VERSION_KEEP_MIN}): the newest few are ALWAYS kept,
 * even past max-age, so a page that hasn't been touched in a year still offers a
 * short rollback trail rather than an empty history. A page within both limits is
 * left untouched.
 */
export const PAGE_VERSION_KEEP = 50;
export const PAGE_VERSION_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000; // 90 days
export const PAGE_VERSION_KEEP_MIN = 3;
/** A version that is or was kept for text that its page doesn't show ({@link PageStore.prunePageVersions}).
 *  Its date is far from its making; the other protected ones have {@link PAGE_VERSION_COALESCE_SECONDS}. */
const KEPT = 'protected_until > created_at + interval \'1 day\'';
/** Leaves these out, for as long as they exist. */
const HIDE_KEPT = `AND (protected_until IS NULL OR NOT ${KEPT})`;
/** How long one stays after somebody has decided about its text. The app says so (`page.olderTextNotNeeded`). */
const KEPT_AFTER_DECISION = 'interval \'30 days\'';

/**
 * How {@link PageStore.upsertPage} snapshots the state it replaces (PVH-1):
 *   • `'coalesced'` (default, every routine save) — skip the capture when a version
 *     already exists within {@link PAGE_VERSION_COALESCE_SECONDS}, so bursts collapse.
 *   • `'force'` (the restore route) — always capture the pre-restore state, bypassing
 *     the coalesce window, so a restore is never destructive even when it lands within
 *     45s of the last save. The identical-data (`IS DISTINCT FROM`) guard still holds.
 */
export type CaptureMode = 'coalesced' | 'force' | 'boundary';

/** Options for {@link PageStore.upsertPage}. */
export interface UpsertPageOptions {
  /** Version-capture behaviour for the state this save replaces. Default `'coalesced'`. */
  captureMode?: CaptureMode;
  /** Restore version JSON onto the current lineage when it round-trips exactly. */
  restore?: boolean;
}

/** Optional atomic replay ledger for {@link PageStore.createRow}. */
export interface CreateRowOptions {
  /** Legacy block-form source page, which may differ from the destination DB host. */
  formPageId?: string;
  idempotency?: {
    /** Stable namespace for this row-create capability (stored in `write_keys.author_subject`). */
    scope: string;
    /** Client-generated replay key within that scope. */
    key: string;
  };
  /** Atomic F-4 publication binding and per-view response ceiling. */
  databaseForm?: {
    viewId: string;
    capabilityHash: string;
    maxResponses: number;
  };
}

/** Publication changed after the route's capability check but before row create. */
export class DatabaseFormAccessLostError extends Error {}

/** A fresh create would exceed the durable per-view response ceiling. */
export class DatabaseFormResponseLimitError extends Error {}

/** Result of a row create that atomically claims an idempotency key. */
export interface CreateRowResult {
  page: StoredPage;
  /** True only when this call won the key claim; false for every replay. */
  created: boolean;
}

/** Identity of one request admitted to the general response ledger. */
export interface IdempotencyRequest {
  actorScope: string;
  key: string;
  fingerprint: string;
  method: string;
  normalizedTarget: string;
}

/** The complete allowlisted response captured for a successful durable write. */
export interface IdempotencyResponse<T = unknown> {
  status: number;
  body: T;
  headers?: {
    contentType?: string;
    location?: string;
  };
}

/** A fresh execution or an exact replay of its committed response. */
export interface IdempotencyOutcome<T = unknown> extends IdempotencyResponse<T> {
  replayed: boolean;
  /** Exact JSON text captured with the successful response. */
  serializedBody?: string;
}

/** One actor reused a key with a different method/path/media-type/body tuple. */
export class IdempotencyKeyReuseError extends Error {
  constructor() {
    super('idempotency key was already used for a different request');
    this.name = 'IdempotencyKeyReuseError';
  }
}

interface IdempotencyResponseRow {
  fingerprint: string;
  status: number | string | null;
  response_body: string;
  content_type: string | null;
  location: string | null;
}

function capturedIdempotencyOutcome<T>(
  request: IdempotencyRequest,
  row: IdempotencyResponseRow,
): IdempotencyOutcome<T> {
  if (row.status == null) {
    throw new Error('idempotency response claim completed without a captured response');
  }
  if (row.fingerprint !== request.fingerprint) {
    throw new IdempotencyKeyReuseError();
  }
  const status = Number(row.status);
  return {
    status,
    body: (status === 204 ? null : JSON.parse(row.response_body)) as T,
    serializedBody: row.response_body,
    headers: {
      ...(row.content_type ? {contentType: row.content_type} : {}),
      ...(row.location ? {location: row.location} : {}),
    },
    replayed: true,
  };
}

/** Internal control flow: return a non-2xx response after rolling its claim back. */
class UnretainedIdempotencyResponse<T> extends Error {
  constructor(readonly response: IdempotencyResponse<T>) {
    super('non-successful idempotent response');
  }
}

/** A conflict was observed but its claimant row was not visible in this snapshot. */
class IdempotencyClaimNotVisibleError extends Error {
  constructor() {
    super('idempotency response claim completed without a captured response');
    this.name = 'IdempotencyClaimNotVisibleError';
  }
}

interface PageStoreSharedState {
  conflictCopiesMinted: number;
  accessGeneration: number;
  agentTokenRevocations: Set<(id: string) => void>;
  ledgerIdsCache: LedgerIds | undefined;
  ledgerPagesCache: {ids: LedgerIds; pages: ManagedPages} | undefined;
}

// Timestamps come back as Date (postgres) or ISO string (pglite); normalize.
const toIso = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString();

// Nullable timestamp (e.g. `deleted_at`): normalize to ISO or null.
const toIsoOrNull = (value: Date | string | null | undefined): string | null =>
  value == null ? null : toIso(value);

// JSONB may be parsed (object) or raw (string) depending on the driver.
const parseJson = <T>(value: T | string | null | undefined, fallback: T): T => {
  if (value == null) return fallback;
  return typeof value === 'string' ? (JSON.parse(value) as T) : value;
};

/** A link in text that the page doesn't show isn't one of its links. */
const shownMentionIds = (value: PageSnapshot | string | null | undefined): string[] => {
  const data = parseSnapshot(value), ids = extractMentionIds(data);
  return ids.length > 0 && hidesOlderText(data) ? [] : ids;
};
const parseSnapshot = (value: PageSnapshot | string | null | undefined): PageSnapshot =>
  parseJson<PageSnapshot>(value, EMPTY_SNAPSHOT);

// One row of the `agent_tokens` table, as read for the redacted management view
// (the `token_hash` column is deliberately never selected into it).
interface AgentTokenDbRow {
  id: string;
  name: string;
  preview: string;
  subject: string;
  issuer: string;
  scope: string;
  created_by: string;
  created_at: Date | string;
  expires_at: Date | string | null;
  last_used_at: Date | string | null;
  revoked_at: Date | string | null;
  remote_ok: boolean;
  web_pages: boolean;
}
const AGENT_TOKEN_COLS = 'id, name, preview, subject, issuer, scope, created_by, created_at, expires_at, last_used_at, revoked_at, remote_ok, web_pages';

const agentTokenMetaFromRow = (row: AgentTokenDbRow): AgentTokenMeta => ({
  id: row.id,
  name: row.name,
  scope: row.scope as AgentTokenScope,
  subject: row.subject,
  issuer: row.issuer,
  createdBy: row.created_by,
  createdAt: toIso(row.created_at),
  expiresAt: toIsoOrNull(row.expires_at),
  lastUsedAt: toIsoOrNull(row.last_used_at),
  preview: row.preview,
  revoked: row.revoked_at != null,
  remote: row.remote_ok === true,
  webPages: row.web_pages === true,
});

/** The edit-log entries of the owner's list of web addresses. */
const WEB_ENTRY = {address: 'agent.web', redirect: 'agent.web.redirect', change: 'agent.webPages'} as const;
const MAX_LOGGED_ADDRESS = 2000;
/** Ends an address that was cut. No address has this character: it would be written as `%E2%80%A6`. */
const CUT = '…';

const metaFromRow = (row: PageRow): PageMeta => ({
  id: row.id,
  rev: Number(row.rev),
  name: row.name,
  listed: row.listed ?? undefined,
  icon: row.icon ?? null,
  ...(row.empty && {empty: true as const}),
  hostedDatabaseId: row.hosted_database_id ?? null,
  parentId: row.parent_id ?? null,
  deletedAt: toIsoOrNull(row.deleted_at),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const pageFromRow = (row: PageRow): StoredPage => ({
  id: row.id,
  rev: Number(row.rev),
  contentEpoch: Number(row.content_epoch),
  name: row.name,
  data: parseSnapshot(row.data),
  hostedDatabaseId: row.hosted_database_id ?? null,
  databaseId: row.database_id ?? null,
  parentId: row.parent_id ?? null,
  properties: parseJson<Record<string, unknown>>(row.properties, {}),
  deletedAt: toIsoOrNull(row.deleted_at),
  // Absent on queries that don't select it; carried by exports so a restore
  // preserves sibling/posting order (LGR-15 — order feeds the ledger hashes).
  ...(row.position != null ? {position: Number(row.position)} : {}),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const databaseFromRow = (row: DatabaseRowRecord) => ({
  rev: Number(row.rev),
  id: row.id,
  pageId: row.page_id,
  name: row.name,
  schema: parseJson<DatabaseSchema>(row.schema, EMPTY_SCHEMA),
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const rowFromPage = (row: PageRow): DatabaseRow => {
  const stored = parseSnapshot(row.data);
  // Columns and all that is calculated from them show what the row's page shows. A page that was
  // just converted keeps its results under the old ids until its next save.
  const data = stored.names.length > 0 && hidesOlderText(stored) ? documentOnly(stored) : stored;
  return {
    id: row.id,
    name: row.name,
    properties: parseJson<Record<string, unknown>>(row.properties, {}),
    exports: projectExports(data),
    parentId: row.parent_id ?? null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
};

/**
 * Resolve a page name that is free among *live* pages (and not already claimed
 * by `taken` in the current batch), appending `" (<label>)"` — then
 * `" (<label> 2)"`, etc. — until it no longer collides. `excludeId` ignores one
 * page's own row (so an overwrite of the same page keeps its name). Names are
 * not unique (migration 0015); this is a courtesy disambiguator for backup
 * import (`label='imported'`) and the mirror's conflict copies
 * (`label='conflicted copy'`), where two identically-named pages would be
 * indistinguishable to the user.
 */
const freeName = async (
  tx: Db,
  base: string,
  taken: Set<string>,
  label: string,
  excludeId?: string,
): Promise<string> => {
  const collides = async (candidate: string): Promise<boolean> => {
    if (taken.has(candidate)) return true;
    const rows = excludeId
      ? await tx.query('SELECT 1 FROM pages WHERE name = $1 AND deleted_at IS NULL AND id <> $2 LIMIT 1', [candidate, excludeId])
      : await tx.query('SELECT 1 FROM pages WHERE name = $1 AND deleted_at IS NULL LIMIT 1', [candidate]);
    return rows.length > 0;
  };
  if (!(await collides(base))) return base;
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? `${base} (${label})` : `${base} (${label} ${n})`;
    if (!(await collides(candidate))) return candidate;
  }
};

/**
 * Strip any trailing `(conflicted copy …)` suffix(es) from a page name (OB-241).
 * A conflict-of-conflict (the owner's in-the-wild case: a copy's OWN mirror file
 * diverges) would otherwise mint `X (conflicted copy T1) (conflicted copy T2)` and
 * deep-chain on every cycle. By re-deriving from the ORIGINAL base name and
 * re-adding exactly one level, the chain is capped at depth 1. This only shapes
 * the *new* copy's name — idempotent reuse keys on the full stored
 * `name LIKE '% (conflicted copy%'` + `data` (see {@link PageStore.importBookPage}),
 * so reuse semantics are unaffected by how the new name is derived. The
 * `[^()]*` class can't span nested parens, so an unrelated `(parenthetical)` in a
 * title is never touched.
 */
const stripConflictSuffix = (name: string): string => {
  for (;;) {
    const next = name.replace(/\s*\(conflicted copy[^()]*\)\s*$/u, '');
    if (next === name) return name;
    name = next;
  }
};

// Column list for a full page fetch, including the hosted-database join.
const PAGE_COLUMNS =
  'p.id, p.rev, p.content_epoch, p.name, p.data, p.database_id, p.parent_id, p.properties, p.deleted_at, p.position, p.created_at, p.updated_at, ' +
  'd.id AS hosted_database_id';
// The sidebar listing key. Shared by `listPages` and the token move plan so the
// predicted order can never drift from the real one (µs `created_at`, no id tie-break).
const PAGE_LIST_ORDER = 'p.position ASC, p.created_at ASC';
const PAGE_FROM = 'pages p LEFT JOIN databases d ON d.page_id = p.id';
/**
 * A page without a title and with nothing in it, or only the empty paragraphs that are left when
 * text is deleted. An icon, a cover or any other property with a value counts as something; a
 * cleared one doesn't, and neither does the page's width. In doubt a page is not empty. CASE keeps
 * the list from reading the content of any page that has a title, hosts a database or is larger
 * than an empty one can well be.
 */
const IS_EMPTY_PAGE = `
  CASE WHEN COALESCE(p.name, '') !~ '\\S' AND d.id IS NULL AND pg_column_size(p.data) < 8192
    THEN COALESCE(p.data->>'editor', 'blocks') = 'blocks'
      AND NOT jsonb_path_exists(p.data, '$.editorjs.blocks[*]')
      AND NOT jsonb_path_exists(p.data, '$.values[*]')
      AND NOT jsonb_path_exists(p.data, '$.names[*]')
      AND NOT jsonb_path_exists(p.data, '$.blockdoc.blocks[*] ? (@.type != "paragraph" || exists(@.text[*]) || exists(@.children[*]))')
      AND jsonb_typeof(p.properties) = 'object'
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(p.properties) = 'object' THEN p.properties END) AS property
        WHERE property.key <> '${FULLWIDTH_PROPERTY_ID}'
          AND property.value NOT IN ('null', '""', '[]', '{}')
          AND NOT (property.key = '${VERIFICATION_PROPERTY_ID}' AND property.value @> '{"verified": false}'))
    ELSE FALSE END`;

/**
 * One-snapshot plan for a token move ($1 moved page, $2 destination parent,
 * $3 supplied order): every live destination sibling other than the moved page,
 * the position the supplied order would give it, whether that rewrites it, and
 * whether its listing place relative to any other sibling can change. Places are
 * `rank()` over {@link PAGE_LIST_ORDER} before and after. Two rows that tie on
 * that key have no defined listing order, so a tie counts as a change whenever
 * either row is rewritten. Ids are compared as text so a malformed supplied id
 * matches nothing instead of failing the cast.
 */
const AGENT_MOVE_PLAN = `
  WITH before AS (
    SELECT p.id, p.position, p.created_at, rank() OVER (ORDER BY ${PAGE_LIST_ORDER}) AS place
    FROM pages p
    WHERE p.id <> $1 AND p.parent_id IS NOT DISTINCT FROM $2 AND p.database_id IS NULL AND p.deleted_at IS NULL
  ), after AS (
    SELECT p.id, p.position, p.position <> p.was AS written, rank() OVER (ORDER BY ${PAGE_LIST_ORDER}) AS place
    FROM (
      SELECT b.id, b.position AS was, b.created_at,
             COALESCE(array_position($3::text[], b.id::text) - 1, b.position) AS position
      FROM before b
    ) p
  )
  SELECT b.id, a.position AS next_position, a.written, EXISTS (
    SELECT 1 FROM before b2 JOIN after a2 ON a2.id = b2.id
    WHERE b2.id <> b.id AND (a.written OR a2.written)
      AND NOT ((b.place < b2.place AND a.place < a2.place) OR (b.place > b2.place AND a.place > a2.place))
  ) AS crosses
  FROM before b JOIN after a ON a.id = b.id`;
export const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGENT_ORDER_UNREADABLE =
  'Cannot reorder pages this token cannot read; omit orderedIds to move the page without reordering its siblings';
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');

type ReadRowLinks = Required<RowLinksInput>;
interface LinkEnd {
  databaseId: string;
  /** Null where that property is gone: then nothing changes at the other end. */
  propertyId: string | null;
}
interface LinkedRows extends RowLinksResult {
  /** The rows that changed, and the databases they are in. */
  changed: string[];
  databases: string[];
}

const linkedIds = ({add, remove}: Omit<ReadRowLinks, 'propertyId'>): string[] => [...add, ...remove].filter((id) => UUID_SHAPE.test(id));

/** Ids that can't be one name no row, which is the answer to a row that isn't there. */
function readRowLinks(input: unknown): ReadRowLinks {
  const {propertyId, add = [], remove = []} = (input ?? {}) as Partial<RowLinksInput>;
  if (typeof propertyId !== 'string' || !isStringArray(add) || !isStringArray(remove)) {
    throw new HTTPException(400, {message: 'propertyId must be a property id, and add and remove arrays of row ids'});
  }
  if (add.length + remove.length > ROW_LINKS_MAX) throw new HTTPException(400, {message: `at most ${ROW_LINKS_MAX} rows can be linked at once`});
  const [more, less] = [add, remove].map((ids) => [...new Set(ids.map(plainId))]);
  if (more.some((id) => less.includes(id))) throw new HTTPException(400, {message: 'a row can be added or removed, not both'});
  if (more.some((id) => !UUID_SHAPE.test(id))) throw new RowLinksError(404, 'row-not-found', 'a row to link to was not found');
  return {propertyId, add: more, remove: less};
}

/** Transaction-scoped advisory lock serializing token moves among root pages. */
const AGENT_ROOT_ORDER_LOCK = 0x0b_a6_e7_01;
/** Throws when whoever asked for a change may no longer make it. It gets the store within the
 *  change's own transaction, when that has waited for all it waits for. */
export type StillAllowed = (store: PageStore) => Promise<void>;
export const NO_CREATE = 'you do not have write access on this instance';
/** What somebody is told who can't do this with a page. One they can't read doesn't exist. */
export function requireDecision(need: 'read' | 'write', {decision, exists}: {decision: Decision; exists: boolean}): void {
  if (!exists || !decision.canRead) throw new HTTPException(404, {message: 'page not found'});
  if (need === 'write' && !decision.canWrite) throw new HTTPException(403, {message: 'you do not have write access to this page'});
}
/** Each statement sees everything committed before it. */
const SEES_COMMITTED = {isolationLevel: 'read committed'} as const;
/** A page got another place while its move waited for the page itself. Moves take their turn
 *  before that, so this one starts again, as after a deadlock. */
class MovedMeanwhileError extends Error {
  readonly code = '40P01';
}
/** How many databases in databases are followed to find who decides about a row. */
const MAX_HOST_DEPTH = 32;
interface AgentMovePlanRow {id: string; next_position: number; written: boolean; crosses: boolean}

/**
 * Atomically claim one `(scope, key)` and create under its stable page id.
 * Replays return the stored page; a hard-purged target is recreated under the
 * recorded id but remains a replay (`created:false`) because this call did not
 * win the claim.
 */
async function claimKeyedCreate(
  tx: Db,
  scope: string,
  key: string,
  create: (id: string) => Promise<StoredPage>,
): Promise<CreateRowResult> {
  const newId = randomUUID();
  const claim = await tx.query<{page_id: string}>(
    `INSERT INTO write_keys (author_subject, client_key, page_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (author_subject, client_key) DO NOTHING
     RETURNING page_id`,
    [scope, key, newId],
  );
  const created = claim.length > 0;
  if (created) return {page: await create(newId), created};

  const keyed = await tx.query<{page_id: string}>(
    'SELECT page_id FROM write_keys WHERE author_subject = $1 AND client_key = $2',
    [scope, key],
  );
  const keyedId = keyed[0]?.page_id ?? newId;
  const rows = await tx.query<PageRow>(`SELECT ${PAGE_COLUMNS} FROM ${PAGE_FROM} WHERE p.id = $1`, [keyedId]);
  if (rows.length > 0) return {page: pageFromRow(rows[0]), created};
  return {page: await create(keyedId), created};
}

/**
 * Stable content hash of an import bundle (ER-6). Re-applying a byte-identical
 * bundle yields the same key, so the second apply short-circuits to the recorded
 * result instead of duplicating the whole library. Pages/databases are sorted by
 * id first so a reordered-but-identical bundle still matches; a genuinely distinct
 * bundle hashes differently and imports normally. SHA-256 (no collision-overwrite
 * risk across distinct bundles); runs in Node ≥ 19 and the browser PGlite home via
 * `globalThis.crypto.subtle`.
 */
async function bundleKey(req: ImportRequest): Promise<string> {
  const byId = <T extends {id: string}>(a: T, b: T): number => a.id.localeCompare(b.id);
  const canonical = JSON.stringify({
    version: req.version ?? null,
    mode: req.mode ?? 'copy',
    pages: [...req.pages].sort(byId),
    databases: [...req.databases].sort(byId),
    // LGR-15: the ledger section is part of the bundle's identity — the same
    // pages WITH a ledger to restore must never dedupe against a prior apply
    // WITHOUT one. `null` (not absent) so a v1 key can't collide by accident.
    ledger: req.ledger ?? null,
    assets: req.assets ?? null,
    pageAccess: req.pageAccess ?? null,
    skipped: req.skipped ?? null,
    instanceId: req.instanceId ?? null,
    ownerSubject: req.ownerSubject ?? null,
    installForeignPageAccess: req.installForeignPageAccess === true,
  });
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Normalize a BYTEA column value to bytes: PGlite and postgres.js hand back a
 * `Uint8Array`; some drivers hand back the `\x…` hex string (LGR-15 backup
 * export reads asset bytes on both backends).
 */
function byteaToBytes(raw: Uint8Array | string): Uint8Array {
  if (typeof raw !== 'string') return raw;
  const hex = raw.startsWith('\\x') ? raw.slice(2) : raw;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * SHA-256 hex of raw bytes — the content-addressed id of an asset (Assets A1).
 * Byte-identical inputs hash identically, so the asset store dedups on it; the id
 * is self-verifying (a content hash, never a guessable sequential handle). Uses
 * the same `globalThis.crypto.subtle` path as {@link bundleKey}, so it runs under
 * Node, the browser PGlite home, and the compiled sidecar alike.
 */
async function assetHash(bytes: Uint8Array): Promise<string> {
  // Copy into a definitely-`ArrayBuffer`-backed view so `subtle.digest`'s
  // `BufferSource` accepts it (a bare `Uint8Array` is `ArrayBufferLike`).
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** An id as the database writes it. It also takes others: in capitals, or without hyphens. */
const plainId = (id: string): string => {
  const digits = id.replace(/[{}-]/g, '').toLowerCase();
  return digits.length === 32 ? digits.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-') : id;
};

const textHash = (text: string): Promise<string> => assetHash(new TextEncoder().encode(text));

const ASSET_ID_RE = /^[0-9a-f]{64}$/;
const ASSET_ID_RUN_RE = /[0-9a-f]{64,}/g;
const MAX_BACKUP_JSON_DEPTH = 100;

/**
 * Asset references are document state, not `asset_refs` state: a moved/copied
 * block can legitimately have no edge row. Match the GC's conservative liveness
 * rule: any known stored 64-hex id appearing anywhere in serialized page data
 * or properties is reachable. Scanning every overlapping window also covers
 * future property names and URL forms such as `/assets/<id>` without coupling
 * backup completeness to today's block schema. The structural walk retains loud
 * missing-byte diagnostics for today's `assetId` and evidence `sha256` shapes.
 */
function referencedAssets(pages: StoredPage[], knownAssetIds: Iterable<string> = []): Map<string, Set<string>> {
  const refs = new Map<string, Set<string>>();
  const known = new Set([...knownAssetIds].filter((id) => ASSET_ID_RE.test(id)));
  const add = (assetId: string, pageId: string): void => {
    const pagesForAsset = refs.get(assetId) ?? new Set<string>();
    pagesForAsset.add(pageId);
    refs.set(assetId, pagesForAsset);
  };
  const scan = (value: unknown, pageId: string): void => {
    const json = JSON.stringify(value);
    if (!json) return;
    for (const match of json.matchAll(ASSET_ID_RUN_RE)) {
      const run = match[0];
      for (let offset = 0; offset <= run.length - 64; offset += 1) {
        const assetId = run.slice(offset, offset + 64);
        if (known.has(assetId)) add(assetId, pageId);
      }
    }
  };
  const walk = (value: unknown, pageId: string, depth: number): void => {
    if (depth > MAX_BACKUP_JSON_DEPTH) {
      throw new BackupFormatError(
        `invalid backup: page ${pageId} JSON exceeds the ${MAX_BACKUP_JSON_DEPTH}-level nesting cap`,
      );
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, pageId, depth + 1);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if ((key === 'assetId' || key === 'sha256') && typeof child === 'string' && ASSET_ID_RE.test(child)) {
        add(child, pageId);
      }
      walk(child, pageId, depth + 1);
    }
  };
  for (const page of pages) {
    // Validate before JSON.stringify: deeply nested hostile input must fail as a
    // clean BackupFormatError, not overflow the serializer's call stack.
    walk(page.data, page.id, 0);
    walk(page.properties, page.id, 0);
    scan(page.data, page.id);
    scan(page.properties, page.id);
  }
  return refs;
}

/** Strict/canonical base64 decoding: Buffer's permissive decoder is unsuitable
 * for a restore manifest because ignored junk would make the JSON lie. */
function decodeBackupBase64(value: string, assetId: string): Uint8Array {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new BackupFormatError(`invalid backup: asset ${assetId} has malformed base64 bytes`);
  }
  const bytes = Uint8Array.from(Buffer.from(value, 'base64'));
  if (Buffer.from(bytes).toString('base64') !== value) {
    throw new BackupFormatError(`invalid backup: asset ${assetId} has non-canonical base64 bytes`);
  }
  return bytes;
}

function safeBackupMime(raw: unknown, assetId: string): string {
  const value = typeof raw === 'string' ? raw : '';
  // eslint-disable-next-line no-control-regex -- header-injection characters are never legitimate
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new BackupFormatError(`invalid backup: asset ${assetId} carries a control character in its mime`);
  }
  const base = value.split(';', 1)[0].trim().toLowerCase();
  return ASSET_MIMES.has(base) ? base : 'application/octet-stream';
}

function partialRestoreDiagnostic(version: 1 | 2): BackupRestoreDiagnostic {
  const missing: BackupRestoreDiagnostic['missing'] = ['complete-asset-manifest', 'page-access-state'];
  if (version === 1) missing.push('ledger-durability-section');
  return {
    code: 'partial-restore',
    version,
    missing,
    message: `partial restore from backup v${version}: missing ${missing.join(', ')}`,
  };
}

function foreignPageAccessDiagnostic(sourceInstanceId: string | undefined, targetInstanceId: string): BackupRestoreDiagnostic {
  const origin = sourceInstanceId ? `foreign instance ${sourceInstanceId}` : 'an origin-less v3 backup';
  return {
    code: 'partial-restore',
    version: 3,
    missing: ['page-access-state'],
    message:
      `partial restore from ${origin}: page access state was skipped for target instance ${targetInstanceId}; ` +
      'pages were restored restricted (pass installForeignPageAccess:true to install it explicitly)',
  };
}

function skippedBackupDiagnostic(skipped: BackupSkippedItem[]): BackupRestoreDiagnostic {
  return {
    code: 'partial-restore',
    version: 3,
    missing: ['scheduled-backup-skips'],
    message: `partial restore from scheduled backup: ${skipped.length} inconsistent item(s) were skipped and recorded`,
  };
}

const MAX_BACKUP_IDENTITY_LENGTH = 2048;

function validBackupIdentity(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && value.length > 0 && value.length <= MAX_BACKUP_IDENTITY_LENGTH);
}

/**
 * Validate the v3 envelope in full before opening the write transaction. This
 * makes a malformed/incomplete manifest a loud no-write failure, not a partly
 * restored library whose broken images are discovered later.
 */
async function preflightBackup(
  req: ImportRequest,
  targetInstanceId: string,
): Promise<{
  diagnostics: BackupRestoreDiagnostic[];
  installPageAccess: boolean;
  skippedPageAccessIds: Set<string>;
}> {
  if (req.version == null) {
    if (req.assets != null || req.pageAccess != null || req.skipped != null) {
      throw new BackupFormatError('invalid import: v3 assets/pageAccess/skipped require an explicit backup format version');
    }
    return {diagnostics: [], installPageAccess: false, skippedPageAccessIds: new Set()}; // ordinary content import, not a backup reader
  }
  if (!Number.isSafeInteger(req.version) || req.version < 1) {
    throw new BackupFormatError(`invalid backup format version ${String(req.version)}`);
  }
  if (req.version > BACKUP_VERSION) {
    throw new BackupFormatError(
      `unsupported backup format version ${req.version}; this build reads through v${BACKUP_VERSION}`,
    );
  }
  if (req.version === 1 || req.version === 2) {
    if (req.assets != null || req.pageAccess != null || req.skipped != null) {
      throw new BackupFormatError(`invalid backup v${req.version}: v3 assets/pageAccess/skipped fields are not allowed`);
    }
    return {diagnostics: [partialRestoreDiagnostic(req.version)], installPageAccess: false, skippedPageAccessIds: new Set()};
  }
  if (!Array.isArray(req.assets) || !Array.isArray(req.pageAccess)) {
    throw new BackupFormatError('invalid backup v3: assets and pageAccess manifests are required');
  }
  if (req.ledger?.assets && req.ledger.assets.length > 0) {
    throw new BackupFormatError('invalid backup v3: ledger.assets must be deduplicated into the top-level assets manifest');
  }
  if (req.instanceId !== undefined && !validBackupIdentity(req.instanceId)) {
    throw new BackupFormatError('invalid backup v3: instanceId must be a non-empty string of at most 2048 characters');
  }
  if (req.ownerSubject !== undefined && !validBackupIdentity(req.ownerSubject)) {
    throw new BackupFormatError('invalid backup v3: ownerSubject must be a non-empty string of at most 2048 characters');
  }
  if (req.installForeignPageAccess !== undefined && typeof req.installForeignPageAccess !== 'boolean') {
    throw new BackupFormatError('invalid backup v3: installForeignPageAccess must be a boolean');
  }

  const pageIds = new Set<string>();
  for (const page of req.pages) {
    if (!page || typeof page.id !== 'string' || pageIds.has(page.id)) {
      throw new BackupFormatError(`invalid backup v3: duplicate or malformed page id ${JSON.stringify(page?.id)}`);
    }
    pageIds.add(page.id);
  }

  if (req.skipped != null && !Array.isArray(req.skipped)) {
    throw new BackupFormatError('invalid backup v3: skipped manifest must be an array');
  }
  const skipped = req.skipped ?? [];
  const skippedAssets = new Map<string, BackupSkippedItem>();
  const skippedPageAccessIds = new Set<string>();
  let sawPageAccessSkip = false;
  for (const item of skipped) {
    if (!item || typeof item.id !== 'string' || typeof item.reason !== 'string') {
      throw new BackupFormatError('invalid backup v3: malformed skipped manifest entry');
    }
    const hasRefs = Array.isArray(item.refs);
    const hasPages = Array.isArray(item.pages);
    if (hasRefs === hasPages) {
      throw new BackupFormatError(`invalid backup v3: skipped item ${JSON.stringify(item.id)} must carry refs or pages`);
    }
    const ids = hasRefs ? item.refs! : item.pages!;
    if (ids.length === 0 || ids.some((id) => typeof id !== 'string') || new Set(ids).size !== ids.length) {
      throw new BackupFormatError(`invalid backup v3: skipped item ${JSON.stringify(item.id)} has malformed page ids`);
    }
    if (hasPages) {
      if (item.id !== 'page-access' || item.reason !== 'page-set-changed' || sawPageAccessSkip) {
        throw new BackupFormatError('invalid backup v3: malformed or duplicate page-access skip');
      }
      sawPageAccessSkip = true;
      for (const id of ids) {
        if (pageIds.has(id)) skippedPageAccessIds.add(id);
      }
      continue;
    }
    if (
      !ASSET_ID_RE.test(item.id) ||
      (item.reason !== 'missing-bytes' && item.reason !== 'hash-mismatch' && item.reason !== 'size-mismatch') ||
      skippedAssets.has(item.id) ||
      ids.some((id) => !pageIds.has(id))
    ) {
      throw new BackupFormatError(`invalid backup v3: malformed or duplicate skipped asset ${JSON.stringify(item.id)}`);
    }
    skippedAssets.set(item.id, item);
  }

  const accessIds = new Set<string>();
  for (const access of req.pageAccess) {
    if (!access || typeof access.pageId !== 'string' || accessIds.has(access.pageId) || !pageIds.has(access.pageId)) {
      throw new BackupFormatError(`invalid backup v3: duplicate or foreign pageAccess id ${JSON.stringify(access?.pageId)}`);
    }
    accessIds.add(access.pageId);
    if (!(PAGE_VISIBILITIES as readonly unknown[]).includes(access.visibility)) {
      throw new BackupFormatError(`invalid backup v3: page ${access.pageId} has unknown visibility ${JSON.stringify(access.visibility)}`);
    }
    if (!(AGENT_EDITS_POLICIES as readonly unknown[]).includes(access.agentEdits)) {
      throw new BackupFormatError(`invalid backup v3: page ${access.pageId} has unknown agentEdits ${JSON.stringify(access.agentEdits)}`);
    }
    if ((access.visibilityUnder !== undefined && (access.visibilityUnder as string === 'inherit' || !PAGE_VISIBILITIES.includes(access.visibilityUnder)))
      || (access.ownAccess !== undefined && typeof access.ownAccess !== 'boolean')) {
      throw new BackupFormatError(`invalid backup v3: page ${access.pageId} has a malformed setting for the pages under it`);
    }
    if (!Array.isArray(access.acl)) {
      throw new BackupFormatError(`invalid backup v3: page ${access.pageId} ACL is not an array`);
    }
    const aclKeys = new Set<string>();
    for (const acl of access.acl) {
      if (!acl || !validBackupIdentity(acl.subject)) {
        throw new BackupFormatError(
          `invalid backup v3: page ${access.pageId} ACL subject must be null or a non-empty string of at most 2048 characters`,
        );
      }
      if (!validBackupIdentity(acl.issuer)) {
        throw new BackupFormatError(
          `invalid backup v3: page ${access.pageId} ACL issuer must be null or a non-empty string of at most 2048 characters`,
        );
      }
      if (!validBackupIdentity(acl.invitedBy)) {
        throw new BackupFormatError(
          `invalid backup v3: page ${access.pageId} ACL invitedBy must be null or a non-empty string of at most 2048 characters`,
        );
      }
      const hasSubject = typeof acl?.subject === 'string' && acl.subject.length > 0;
      const hasEmail = typeof acl?.email === 'string' && acl.email.length > 0;
      if (hasSubject === hasEmail || (hasEmail && (typeof acl.issuer !== 'string' || acl.issuer.length === 0))) {
        throw new BackupFormatError(`invalid backup v3: page ${access.pageId} has a malformed ACL grantee`);
      }
      if (acl.level !== 'read' && acl.level !== 'write') {
        throw new BackupFormatError(`invalid backup v3: page ${access.pageId} has unknown ACL level ${JSON.stringify(acl.level)}`);
      }
      if (acl.under !== undefined && acl.under !== 'read' && acl.under !== 'write') {
        throw new BackupFormatError(`invalid backup v3: page ${access.pageId} has a malformed ACL entry`);
      }
      if (typeof acl.createdAt !== 'string' || !Number.isFinite(Date.parse(acl.createdAt))) {
        throw new BackupFormatError(`invalid backup v3: page ${access.pageId} has an invalid ACL timestamp`);
      }
      const key = hasSubject ? `subject:${acl.subject}` : `email:${acl.email!.toLowerCase()}`;
      if (aclKeys.has(key)) throw new BackupFormatError(`invalid backup v3: page ${access.pageId} repeats ACL ${key}`);
      aclKeys.add(key);
    }
  }
  if (accessIds.size !== pageIds.size) {
    const missing = [...pageIds].filter((id) => !accessIds.has(id));
    const unrecorded = missing.filter((id) => !skippedPageAccessIds.has(id));
    if (unrecorded.length > 0) {
      throw new BackupFormatError(`invalid backup v3: pageAccess is missing page(s): ${unrecorded.join(', ')}`);
    }
  }

  const manifestIds = new Set<string>();
  for (const asset of req.assets) {
    if (!asset || typeof asset.id !== 'string' || !ASSET_ID_RE.test(asset.id) || manifestIds.has(asset.id)) {
      throw new BackupFormatError(`invalid backup v3: duplicate or malformed asset id ${JSON.stringify(asset?.id)}`);
    }
    manifestIds.add(asset.id);
  }
  for (const id of skippedAssets.keys()) {
    if (manifestIds.has(id)) throw new BackupFormatError(`invalid backup v3: asset ${id} is both present and skipped`);
  }
  const expectedRefs = referencedAssets(req.pages, [...manifestIds, ...skippedAssets.keys()]);
  for (const asset of req.assets) {
    if (typeof asset.mime !== 'string' || typeof asset.bytesBase64 !== 'string' || !Number.isSafeInteger(asset.size) || asset.size < 0) {
      throw new BackupFormatError(`invalid backup v3: asset ${asset.id} has malformed bytes metadata`);
    }
    const bytes = decodeBackupBase64(asset.bytesBase64, asset.id);
    if (bytes.byteLength !== asset.size) {
      throw new BackupFormatError(`invalid backup v3: asset ${asset.id} declares ${asset.size} bytes but contains ${bytes.byteLength}`);
    }
    if (bytes.byteLength > DEFAULT_MAX_ASSET_BYTES) {
      throw new BackupFormatError(`invalid backup v3: asset ${asset.id} exceeds the ${DEFAULT_MAX_ASSET_BYTES}-byte asset cap`);
    }
    const actual = await assetHash(bytes);
    if (actual !== asset.id) {
      throw new BackupFormatError(`invalid backup v3: asset ${asset.id} bytes hash to ${actual}`);
    }
    safeBackupMime(asset.mime, asset.id);
    if (!Array.isArray(asset.refs) || asset.refs.some((id) => typeof id !== 'string')) {
      throw new BackupFormatError(`invalid backup v3: asset ${asset.id} refs are malformed`);
    }
    const actualRefs = new Set(asset.refs);
    if (actualRefs.size !== asset.refs.length || [...actualRefs].some((id) => !pageIds.has(id))) {
      throw new BackupFormatError(`invalid backup v3: asset ${asset.id} has duplicate or foreign page refs`);
    }
    const expected = expectedRefs.get(asset.id);
    if (!expected) throw new BackupFormatError(`invalid backup v3: asset ${asset.id} is not referenced by a selected page`);
    const missingRefs = [...expected].filter((id) => !actualRefs.has(id));
    const extraRefs = [...actualRefs].filter((id) => !expected.has(id));
    if (missingRefs.length > 0 || extraRefs.length > 0) {
      throw new BackupFormatError(
        `invalid backup v3: asset ${asset.id} ref manifest differs from page state` +
          `${missingRefs.length ? `; missing ${missingRefs.join(', ')}` : ''}` +
          `${extraRefs.length ? `; extra ${extraRefs.join(', ')}` : ''}`,
      );
    }
  }
  for (const [id, item] of skippedAssets) {
    const expected = expectedRefs.get(id);
    if (!expected) throw new BackupFormatError(`invalid backup v3: skipped asset ${id} is not referenced by a selected page`);
    const actual = new Set(item.refs!);
    const missingRefs = [...expected].filter((pageId) => !actual.has(pageId));
    const extraRefs = [...actual].filter((pageId) => !expected.has(pageId));
    if (missingRefs.length > 0 || extraRefs.length > 0) {
      throw new BackupFormatError(`invalid backup v3: skipped asset ${id} ref manifest differs from page state`);
    }
  }
  const missingAssets = [...expectedRefs.keys()].filter((id) => !manifestIds.has(id));
  const unrecordedAssets = missingAssets.filter((id) => !skippedAssets.has(id));
  if (unrecordedAssets.length > 0) {
    throw new BackupFormatError(`invalid backup v3: referenced asset bytes are missing: ${unrecordedAssets.join(', ')}`);
  }
  const sameOrigin = req.instanceId !== undefined && req.instanceId === targetInstanceId;
  const installPageAccess = sameOrigin || req.installForeignPageAccess === true;
  const diagnostics: BackupRestoreDiagnostic[] = [];
  if (skipped.length > 0) diagnostics.push(skippedBackupDiagnostic(skipped));
  if (!installPageAccess) diagnostics.push(foreignPageAccessDiagnostic(req.instanceId, targetInstanceId));
  return {
    diagnostics,
    installPageAccess,
    skippedPageAccessIds,
  };
}

/**
 * Normalize a `BYTEA` value to a `Uint8Array`. PGlite returns a `Uint8Array` and
 * node-postgres a `Buffer` (a `Uint8Array` subclass); a wire backend may hand back
 * a `\x…` hex string. All three collapse here so `getAsset` always yields bytes.
 */
function toBytes(value: Uint8Array | string): Uint8Array {
  if (typeof value === 'string') {
    const hex = value.startsWith('\\x') ? value.slice(2) : value;
    return Uint8Array.from(Buffer.from(hex, 'hex'));
  }
  return value instanceof Uint8Array ? value : new Uint8Array(value);
}

/** What a move does to who can read: the plan, and whether the person shares by it. */
interface MoveAccess {
  plan: MovePlan;
  shared: boolean;
  library: EffectiveVisibility;
}

/**
 * The one and only OpenBook storage implementation: pages in Postgres. The
 * embedded (desktop) and remote (server) modes differ only in the {@link Db}
 * backend passed in.
 */
/** The people added to pages above one, and what of that whoever `manages` those pages may know. */
function addedAbove(nodes: AccessNodes, id: string, library: EffectiveVisibility, manages: (id: string) => boolean) {
  const up = nodes.get(id)?.up;
  const above = up ? foldAccess(nodes, library)(up)!.passes.grants : [];
  const shown = above.filter(({from}) => manages(from)).map(({from, grant}) => ({
    subject: grant.subject ?? null, email: grant.email ?? null, level: grant.level, page: {id: from, name: nodes.get(from)!.name},
  }));
  const who = ({subject, email}: {subject?: string | null; email?: string | null}): string => subject ?? email!.toLowerCase();
  const known = new Set(shown.map(who));
  const more = new Set(above.map(({grant}) => who(grant)).filter((one) => !known.has(one))).size;
  return {above, shown, more, reachers: {names: [...new Set(shown.map(({email, subject}) => email ?? subject!))], more}};
}

/** Everything that decides who can open what, apart from rows that only go with their page. */
async function versionOf(library: EffectiveVisibility, databases: Array<{id: string; page_id: string}>, nodes: AccessNodes): Promise<string | undefined> {
  // Not from `node:crypto`: the store also runs in a browser, which has this only on a safe
  // connection. Without it nothing is said, and the app asks once more than it had to.
  const subtle = globalThis.crypto.subtle as SubtleCrypto | undefined;
  if (!subtle) return undefined;
  const settings: string[] = [];
  for (const {id, up, row, visibility, visibilityUnder, ownAccess, trashed, grants} of nodes.values()) {
    if (row && visibility === 'inherit' && !visibilityUnder && !ownAccess && grants.length === 0) continue;
    settings.push(JSON.stringify([id, up, visibility, visibilityUnder, ownAccess, trashed, grants.map((one) => JSON.stringify(one)).sort()]));
  }
  const all = JSON.stringify([library, databases.map(({id, page_id}) => [id, page_id]), settings.sort()]);
  const digest = await subtle.digest('SHA-256', new TextEncoder().encode(all));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export class PageStore {
  constructor(
    private readonly db: Db,
    private readonly sharedState: PageStoreSharedState = {
      conflictCopiesMinted: 0,
      accessGeneration: 0,
      agentTokenRevocations: new Set(),
      ledgerIdsCache: undefined,
      ledgerPagesCache: undefined,
    },
    private readonly agentRetryOwned = false,
    private readonly requireJsonRevision = false,
  ) {}

  /**
   * Count of **brand-new** "(conflicted copy)" pages minted by
   * {@link importBookPage} (ER-2 metric). The OB-241 idempotent-reuse branch does
   * NOT increment this — only a genuinely distinct divergent edit does — so the
   * mirror's per-page-id copy cap (ER-4) can detect a storm regression without
   * being fooled by repeated re-applies of the same content.
   */
  get copiesMinted(): number {
    return this.sharedState.conflictCopiesMinted;
  }

  /**
   * A monotonically increasing "access epoch" bumped whenever anything that can
   * change a read/write decision is mutated — a page's visibility, a per-page
   * ACL grant, the instance policy (guest gate / trusted issuers / owner), the
   * member roster, a sign-in claim, or a page delete/restore. The live-stream
   * read gate (`streamGates`) caches its per-page `canReadPage` decision for a
   * connection's life and re-evaluates only when this epoch advances, so the
   * firehose doesn't re-authorize every `yupdate` frame yet a permission change
   * takes effect on the very next frame (Collab T1). Coarse by design: any access
   * mutation invalidates every cached decision — always safe (never stale-allows),
   * at most an occasional needless re-check.
   */
  /** The current access epoch. */
  accessGeneration(): number {
    return this.sharedState.accessGeneration;
  }
  /** Advance the access epoch — call after any read/write-affecting mutation. */
  private bumpAccess(): void {
    this.sharedState.accessGeneration += 1;
  }

  /**
   * Return a completed matching response without claiming or executing a write.
   * Used by destroy routes before their target-existence precondition.
   */
  async probeIdempotentWrite<T>(request: IdempotencyRequest): Promise<IdempotencyOutcome<T> | null> {
    const prior = await this.db.query<IdempotencyResponseRow>(
      `SELECT fingerprint, status, response_body, content_type, location
       FROM idempotency_responses
       WHERE actor_scope = $1 AND idempotency_key = $2`,
      [request.actorScope, request.key],
    );
    if (prior.length === 0 || prior[0].status == null) return null;
    return capturedIdempotencyOutcome<T>(request, prior[0]);
  }

  /**
   * Execute one durable HTTP write under the response-capturing ledger.
   *
   * The claim, callback mutations, JSON serialization, and response capture all
   * use one outer transaction. Methods invoked on the callback store are bound
   * to that transaction, with their nested `begin` calls contained by savepoints,
   * while cache/access-generation state stays shared with the owning store. A
   * thrown error or non-2xx callback result rolls the claim and every mutation back.
   */
  async idempotentWrite<T>(
    request: IdempotencyRequest,
    execute: (transactionStore: PageStore) => Promise<IdempotencyResponse<T>>,
  ): Promise<IdempotencyOutcome<T>> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.db.begin(async (tx) => {
          const claimed = await tx.query<{idempotency_key: string}>(
            `INSERT INTO idempotency_responses
             (actor_scope, idempotency_key, fingerprint, method, normalized_target)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (actor_scope, idempotency_key) DO NOTHING
           RETURNING idempotency_key`,
            [
              request.actorScope,
              request.key,
              request.fingerprint,
              request.method,
              request.normalizedTarget,
            ],
          );

          if (claimed.length === 0) {
            // On real Postgres, the unique-key conflict waits for the claimant's
            // transaction. This statement then reads its committed completion.
            const prior = await tx.query<IdempotencyResponseRow>(
              `SELECT fingerprint, status, response_body, content_type, location
             FROM idempotency_responses
             WHERE actor_scope = $1 AND idempotency_key = $2`,
              [request.actorScope, request.key],
            );
            if (prior.length === 0) {
              throw new IdempotencyClaimNotVisibleError();
            }
            return capturedIdempotencyOutcome<T>(request, prior[0]);
          }

          const response = await execute(new PageStore(tx, this.sharedState, false, this.requireJsonRevision));
          if (!Number.isInteger(response.status) || response.status < 200 || response.status > 299) {
            throw new UnretainedIdempotencyResponse(response);
          }
          // Serialization is deliberately inside the transaction: a response that
          // cannot be completely constructed must not commit its mutation.
          const serializedBody = response.status === 204 ? '' : JSON.stringify(response.body);
          if (serializedBody === undefined) throw new Error('idempotent response body is not JSON-serializable');
          await tx.query(
            `UPDATE idempotency_responses
           SET status = $3,
               response_body = $4,
               content_type = $5,
               location = $6,
               completed_at = now()
           WHERE actor_scope = $1 AND idempotency_key = $2`,
            [
              request.actorScope,
              request.key,
              response.status,
              serializedBody,
              response.headers?.contentType ?? null,
              response.headers?.location ?? null,
            ],
          );
          return {...response, serializedBody, replayed: false};
        }, {isolationLevel: 'read committed'});
      } catch (err) {
        if (err instanceof IdempotencyClaimNotVisibleError && attempt === 0) continue;
        if (err instanceof UnretainedIdempotencyResponse) {
          return {...err.response, replayed: false};
        }
        throw err;
      }
    }
    throw new Error('idempotency response claim retry exhausted');
  }

  // ── Ledger (LGR-3): the store-level write guards + the one sanctioned writer ──

  /**
   * The ledger writer for this store — the ONLY code allowed to mutate ledger
   * rows. Lazily constructed; safe in both server and in-webview (browser-local)
   * mode, which is exactly why the guards below live HERE and not in the HTTP
   * routes: `LocalDataClient` bypasses HTTP entirely.
   */
  private ledgerStore: LedgerStore | null = null;
  get ledger(): LedgerStore {
    if (!this.ledgerStore) this.ledgerStore = new LedgerStore(this, this.db);
    return this.ledgerStore;
  }

  /**
   * Cached ledger ids from `settings` (`undefined` = unknown / not seeded yet —
   * the "absent" case is deliberately NOT cached, see {@link ledgerIds}).
   * Invalidated by {@link setSetting} whenever the recording key is written, so
   * the guards arm on the very write that seeds the ledger.
   */
  /** Drop the cached ledger ids (the seed writes the settings row on its own
   *  transaction, bypassing {@link setSetting}'s invalidation). */
  invalidateLedgerIds(): void {
    this.sharedState.ledgerIdsCache = undefined;
  }

  /**
   * The recorded ledger ids, or `null` when the ledger has never been seeded.
   *
   * Only a POSITIVE result is cached (LGR-3 F8). Caching the negative one was a
   * multi-process footgun: against external Postgres, a process that booted
   * before the ledger was seeded would cache `null` forever — same-process
   * `setSetting` is the only thing that clears it — leaving EVERY store-level
   * ledger guard disarmed in that process until it restarted, while another
   * process happily served a seeded ledger. A miss costs one indexed settings
   * read; once seeded, the ids never change, so the hot path still caches.
   */
  async ledgerIds(): Promise<LedgerIds | null> {
    if (this.sharedState.ledgerIdsCache != null) return this.sharedState.ledgerIdsCache;
    const ids = await this.getSetting<LedgerIds>(LEDGER_DB_SETTING_KEY);
    const resolved = ids && ids.hostPageId && ids.hostPages ? ids : null;
    this.sharedState.ledgerIdsCache = resolved ?? undefined; // never cache "not seeded"
    return resolved;
  }

  /**
   * LGR-7: run the INDEPENDENT invariant verifier against raw storage. Its own
   * SQL reads — deliberately not the LedgerStore query/validator paths — so an
   * out-of-band mutation that slipped past enforcement is still caught.
   * Read-only; `findings: []` = clean.
   */
  verifyLedger(): Promise<LedgerVerifyReport> {
    return verifyLedger(this.db);
  }

  /** The ledger's databases and pages, or `null` when it has never been seeded.
   *  What every ledger rule below asks: none of them compares an id itself. */
  private async ledgerPages(): Promise<ManagedPages | null> {
    const ids = await this.ledgerIds();
    if (!ids) return null;
    if (this.sharedState.ledgerPagesCache?.ids !== ids) {
      this.sharedState.ledgerPagesCache = {ids, pages: ManagedPages.ledger(ids)};
    }
    return this.sharedState.ledgerPagesCache.pages;
  }

  /** The AI usage log's database and page, or `null` before its first use. */
  private async usagePages(): Promise<ManagedPages | null> {
    const ids = await this.getSetting<{databaseId?: string; hostPageId?: string | null}>(USAGE_DB_SETTING_KEY);
    return ids?.databaseId ? ManagedPages.usage({databaseId: ids.databaseId, hostPageId: ids.hostPageId}) : null;
  }

  /** True for one of the four server-managed ledger databases. */
  async isLedgerDatabase(databaseId: string): Promise<boolean> {
    return (await this.ledgerPages())?.databases.has(databaseId) ?? false;
  }

  /** True for an authoritative server-managed database (AI usage or ledger). */
  async isManagedDatabase(databaseId: string): Promise<boolean> {
    return (await this.managedDatabases())(databaseId);
  }

  /** {@link isManagedDatabase} for many databases, reading the settings once. */
  async managedDatabases(): Promise<(databaseId: string) => boolean> {
    const managed = await Promise.all([this.usagePages(), this.ledgerPages()]);
    return (databaseId) => managed.some((pages) => pages?.databases.has(databaseId));
  }

  /**
   * True for one of the FIVE ledger host pages — the root, or one of the four
   * per-database hosts. These are the pages whose access decision every ledger
   * row inherits, so they carry the confidentiality of the whole ledger (see
   * {@link setPageVisibility}).
   */
  async isLedgerHostPage(pageId: string): Promise<boolean> {
    return (await this.ledgerPages())?.hosts.has(pageId) ?? false;
  }

  /** True for the ledger root page, a ledger database's host page, or any row of
   *  a ledger database. Issues its own query — code inside an open transaction
   *  MUST use {@link isLedgerPageOn} with its `tx` instead. */
  async isLedgerPage(pageId: string): Promise<boolean> {
    const ledger = await this.ledgerPages();
    return ledger !== null && this.isLedgerPageOn(this.db, ledger, pageId);
  }

  /**
   * {@link isLedgerPage} on a caller-supplied queryable.
   *
   * DEADLOCK SAFETY — this overload exists because getting it wrong wedges the
   * whole process. On the embedded PGlite backend a top-level `query` and a
   * `begin` share ONE non-reentrant FIFO mutex (see `dbCore.ts`), so a query
   * issued against the OUTER `this.db` handle from inside an open transaction
   * queues behind the very transaction that is awaiting it: the transaction
   * never settles, and since `Mutex.tail` is then chained to a promise that
   * never resolves, every subsequent database call in the process hangs too —
   * recoverable only by restart. `stripManagedLedger` did exactly this, wedging
   * any import of a bundle that contained a parented page (i.e. essentially
   * every real backup restore). Inside `begin`, always pass `tx`.
   */
  private isLedgerPageOn(q: Db, ledger: ManagedPages, pageId: string): Promise<boolean> {
    return ledger.hasPage(q, pageId);
  }

  /** Store-level ledger write-gate for the generic DATABASE mutation surface. */
  private async assertNotLedgerDatabase(databaseId: string): Promise<void> {
    if (await this.isLedgerDatabase(databaseId)) {
      throw new LedgerError('managed', 'this database is part of the server-managed ledger and can only be changed through the ledger API');
    }
  }

  /** Store-level ledger write-gate for the generic PAGE mutation surface. */
  private async assertNotLedgerPage(pageId: string): Promise<void> {
    if (await this.isLedgerPage(pageId)) {
      throw new LedgerError('managed', 'this page is part of the server-managed ledger and can only be changed through the ledger API');
    }
  }

  /** Apply pending migrations. Idempotent. */
  async migrate(): Promise<void> {
    await runMigrations(this.db);
  }

  /** Release the underlying database. */
  async close(): Promise<void> {
    await this.db.close();
  }

  /**
   * Embedded-mode (PGlite) self-maintenance: bound the WAL and reclaim dead
   * tuples. PGlite is PostgreSQL compiled to single-process WASM with **no
   * background workers** — no checkpointer, no autovacuum — so nothing advances
   * the checkpoint or vacuums unless explicitly asked (OB-164). Without this:
   *  - the WAL grows unbounded, so an unclean shutdown leaves no recent valid
   *    checkpoint → startup PANIC ("could not locate a valid checkpoint record");
   *  - `pages` accumulates the MVCC dead tuples left by save-on-edit `UPDATE`s →
   *    multi-GB heap bloat.
   * `CHECKPOINT` flushes + recycles WAL; `VACUUM (ANALYZE)` reclaims dead tuples
   * and refreshes the planner stats autovacuum would normally maintain. Real
   * Postgres does both itself, so the caller gates this to embedded mode.
   *
   * Both run as standalone statements — `VACUUM` cannot run inside a transaction
   * — so they go through plain `query`; the PGlite mutex still serializes them
   * against concurrent writers.
   */
  async maintain(signal?: AbortSignal): Promise<void> {
    await this.db.query('CHECKPOINT');
    if (signal?.aborted) return;
    await this.db.query('VACUUM (ANALYZE)');
  }

  /**
   * Force a WAL checkpoint. Run on graceful shutdown (embedded mode) so a hard
   * kill immediately after exit always has a recent on-disk checkpoint to
   * recover from. Cheaper than {@link maintain} (no vacuum), so it won't stall
   * close under load.
   */
  async checkpoint(): Promise<void> {
    await this.db.query('CHECKPOINT');
  }

  /** Current on-disk size of the database, in bytes. */
  async databaseSize(): Promise<number> {
    const rows = await this.db.query<{size: string | number}>(
      'SELECT pg_database_size(current_database()) AS size',
    );
    return Number(rows[0]?.size ?? 0);
  }

  /**
   * Heavy on-demand compaction (embedded PGlite). `VACUUM FULL` rewrites each
   * table to *physically* reclaim the dead-tuple bloat a plain `VACUUM` only
   * marks reusable — the one-shot tool for shrinking an already-bloated heap
   * (OB-164), versus the periodic {@link maintain} that keeps it flat. Bracketed
   * with `CHECKPOINT` so the WAL is flushed and recycled around the rewrite.
   *
   * `VACUUM FULL` takes an exclusive lock and, like all maintenance statements,
   * can't run inside a transaction — so it goes through plain `query`, and the
   * PGlite mutex serializes everything else against it for the duration. That's
   * why this is a user-initiated action (with a progress indicator), not a
   * background job. Returns the before/after on-disk size in bytes.
   */
  async compact(): Promise<{before: number; after: number}> {
    const before = await this.databaseSize();
    await this.db.query('CHECKPOINT');
    await this.db.query('VACUUM (FULL, ANALYZE)');
    await this.db.query('CHECKPOINT');
    const after = await this.databaseSize();
    return {before, after};
  }

  /**
   * List page metadata in sidebar order (`position` ascending within each
   * sibling group; `created_at` breaks ties). Database *rows* (pages tagged
   * with a `database_id`) are excluded so the sidebar shows only top-level
   * pages; rows are listed through the database APIs instead. Each entry
   * carries `hostedDatabaseId` when the page hosts a database. Because the list
   * is position-ordered, `buildTree` (UI) yields each parent's children in
   * their manual order.
   */
  async listPages(): Promise<PageMeta[]> {
    const rows = await this.db.query<PageRow>(
      `SELECT p.id, p.rev, p.name, p.listed, p.parent_id, p.deleted_at, p.created_at, p.updated_at, d.id AS hosted_database_id,
              (p.properties->>'sys_icon') AS icon, ${IS_EMPTY_PAGE} AS empty
       FROM ${PAGE_FROM}
       WHERE p.database_id IS NULL AND p.deleted_at IS NULL
       ORDER BY ${PAGE_LIST_ORDER}`,
    );
    return rows.map(metaFromRow);
  }

  /** Whether {@link listPages} says that this page is empty. */
  async isEmptyPage(id: string): Promise<boolean> {
    const rows = await this.db.query<{empty: boolean}>(
      `SELECT ${IS_EMPTY_PAGE} AS empty FROM ${PAGE_FROM} WHERE p.id = $1 AND p.database_id IS NULL AND p.deleted_at IS NULL`,
      [id],
    );
    return rows[0]?.empty ?? false;
  }

  /**
   * Every live page — including database rows (they're pages too) — as raw
   * `{id, name, data}` for the search indexer. Mirrors the query the hosted
   * {@link AiService} runs; the in-webview {@link LocalSearchIndex} calls this so
   * lexical content search works with no server.
   */
  async indexablePages(): Promise<IndexablePage[]> {
    return this.db.query<IndexablePage>(INDEXABLE_PAGES_SQL);
  }

  // ── Whole-space backup ───────────────────────────────────────────────────────

  /** Export every live page (full data, nesting, database membership) + every
   *  database — the entire library as one bundle. When a ledger is seeded the
   *  bundle also carries its durability surface (LGR-15); v3 additionally
   *  carries every referenced asset and every page's stored access posture. */
  async exportAll(exportedAt: string = new Date().toISOString()): Promise<LibraryBackup> {
    const snapshot = await this.captureBackupSnapshot(exportedAt);
    const assets = await this.exportAssets(snapshot.pages);
    const pageAccess = await this.exportPageAccess(snapshot.pages.map((page) => page.id));
    return {
      ...snapshot.envelope,
      pages: snapshot.pages,
      databases: snapshot.databases,
      assets,
      pageAccess,
      ...(snapshot.ledger ? {ledger: snapshot.ledger} : {}),
    };
  }

  /**
   * Write the canonical v3 envelope incrementally. Scheduled backups use this
   * path so asset bytes, base64, and JSON are retained for one asset at a time,
   * never for the whole corpus. Every writer call is awaited, providing the
   * filesystem writer's backpressure boundary.
   */
  async exportAllTo(
    write: (chunk: string) => Promise<unknown>,
    exportedAt: string = new Date().toISOString(),
    opts: {skipInconsistent?: boolean} = {},
  ): Promise<{skipped: BackupSkippedItem[]}> {
    const snapshot = await this.captureBackupSnapshot(exportedAt);
    const skipped: BackupSkippedItem[] = [];
    const skippedManifest = opts.skipInconsistent ? skipped : undefined;
    const writeArray = async <T>(items: Iterable<T> | AsyncIterable<T>): Promise<void> => {
      await write('[');
      let first = true;
      for await (const item of items) {
        await write(`${first ? '' : ','}${JSON.stringify(item)}`);
        first = false;
      }
      await write(']');
    };

    // JSON.stringify preserves insertion order for these string keys. Keeping
    // the existing field order makes streamed snapshots byte-for-byte identical
    // to exportAll() for a stable store and timestamp.
    await write(JSON.stringify(snapshot.envelope).slice(0, -1));
    await write(',"pages":');
    await writeArray(snapshot.pages);
    await write(',"databases":');
    await writeArray(snapshot.databases);
    await write(',"assets":');
    await writeArray(this.exportAssetEntries(snapshot.pages, skippedManifest));
    const pageAccess = await this.exportPageAccess(snapshot.pages.map((page) => page.id), skippedManifest);
    await write(',"pageAccess":');
    await writeArray(pageAccess);
    if (skipped.length > 0) {
      await write(',"skipped":');
      await writeArray(skipped);
    }
    if (snapshot.ledger) {
      await write(`,"ledger":${JSON.stringify(snapshot.ledger)}`);
    }
    await write('}');
    return {skipped};
  }

  private async captureBackupSnapshot(exportedAt: string): Promise<{
    envelope: Pick<LibraryBackup, 'version' | 'exportedAt' | 'instanceId' | 'ownerSubject'>;
    pages: StoredPage[];
    databases: StoredDatabase[];
    ledger: LedgerBackupSection | undefined;
  }> {
    const instanceId = await this.ensureInstanceId();
    const {ownerSubject} = await this.getInstanceConfig();
    const pageRows = await this.db.query<PageRow>(
      `SELECT ${PAGE_COLUMNS} FROM ${PAGE_FROM} WHERE p.deleted_at IS NULL ORDER BY p.created_at ASC`,
    );
    const dbRows = await this.db.query<DatabaseRowRecord>(
      'SELECT id, page_id, name, schema, created_at, updated_at, rev FROM databases',
    );
    const pages = pageRows.map(pageFromRow);
    // Keep reads sequential: the embedded PGlite adapter serializes through a
    // single mutex, and a failing completeness branch must settle before cleanup
    // closes the store (no orphaned sibling promise still queued on the mutex).
    const ledger = await this.exportLedgerSection();
    return {
      envelope: {
        version: BACKUP_VERSION,
        exportedAt,
        instanceId,
        ...(ownerSubject ? {ownerSubject} : {}),
      },
      pages,
      databases: dbRows.map(databaseFromRow),
      ledger,
    };
  }

  /** Build and self-verify the v3 content-addressed asset manifest. */
  private async exportAssets(pages: StoredPage[]): Promise<BackupAsset[]> {
    const assets: BackupAsset[] = [];
    for await (const asset of this.exportAssetEntries(pages)) assets.push(asset);
    return assets;
  }

  /** Yield one verified asset at a time so scheduled writers stay bounded. */
  private async *exportAssetEntries(
    pages: StoredPage[],
    skipped?: BackupSkippedItem[],
  ): AsyncGenerator<BackupAsset> {
    // Seed the document scanner with every actually stored id. This makes the
    // backup liveness set a superset of the GC's `position(a.id IN ...::text)`
    // predicate without treating unrelated 64-hex document hashes as assets.
    const stored = await this.db.query<{id: string}>('SELECT id FROM assets');
    const wanted = referencedAssets(pages, stored.map((asset) => asset.id));
    let captured = 0;
    for (const id of [...wanted.keys()].sort()) {
      const refs = [...wanted.get(id)!].sort();
      const rows = await this.db.query<{id: string; mime: string; size: number | string; bytes: Uint8Array | string}>(
        'SELECT id, mime, size, bytes FROM assets WHERE id = $1',
        [id],
      );
      if (rows.length === 0) {
        if (skipped) {
          skipped.push({id, refs, reason: 'missing-bytes'});
          continue;
        }
        throw new BackupFormatError(
          `backup incomplete: referenced asset ${id} has no stored bytes (pages: ${refs.join(', ')})`,
        );
      }
      const bytes = byteaToBytes(rows[0].bytes);
      const actual = await assetHash(bytes);
      if (actual !== id) {
        if (skipped) {
          skipped.push({id, refs, reason: 'hash-mismatch'});
          continue;
        }
        throw new BackupFormatError(`backup incomplete: asset ${id} bytes hash to ${actual}`);
      }
      if (Number(rows[0].size) !== bytes.byteLength) {
        if (skipped) {
          skipped.push({id, refs, reason: 'size-mismatch'});
          continue;
        }
        throw new BackupFormatError(
          `backup incomplete: asset ${id} stores size ${String(rows[0].size)} but contains ${bytes.byteLength} bytes`,
        );
      }
      yield {
        id,
        mime: rows[0].mime,
        size: bytes.byteLength,
        bytesBase64: Buffer.from(bytes).toString('base64'),
        refs,
      };
      captured += 1;
    }
    // Deliberately redundant with the missing-row throw: keep the writer's
    // completeness invariant obvious if the loop is later batched/streamed.
    const accounted = captured + (skipped?.filter((item) => item.refs).length ?? 0);
    if (accounted !== wanted.size) {
      throw new BackupFormatError(`backup incomplete: accounted for ${accounted} of ${wanted.size} referenced assets`);
    }
  }

  /** Export exactly one access-state record per live exported page. */
  private async exportPageAccess(pageIds: string[], skipped?: BackupSkippedItem[]): Promise<BackupPageAccess[]> {
    const expected = new Set(pageIds);
    const readRows = () => this.db.query<{id: string; visibility: string; visibility_under: EffectiveVisibility | null; own_access: boolean; agent_edits: string}>(
      'SELECT id, visibility, visibility_under, own_access, agent_edits FROM pages WHERE deleted_at IS NULL ORDER BY created_at ASC',
    );
    let rows = await readRows();
    const coherent = (): boolean => rows.length === expected.size && rows.every((row) => expected.has(row.id));
    if (!coherent()) {
      if (!skipped) {
        throw new BackupFormatError('backup incomplete: page access state changed while the page snapshot was captured');
      }
      // A fast retry handles a page mutation that committed between the two
      // snapshot queries. If the set is still different, preserve access for
      // the intersection and record the race instead of failing the backup.
      rows = await readRows();
      if (!coherent()) {
        const current = new Set(rows.map((row) => row.id));
        const changed = [
          ...pageIds.filter((id) => !current.has(id)),
          ...rows.map((row) => row.id).filter((id) => !expected.has(id)),
        ].sort();
        skipped.push({id: 'page-access', pages: changed, reason: 'page-set-changed'});
        rows = rows.filter((row) => expected.has(row.id));
      }
    }
    const aclRows = await this.db.query<AclRow>(
      `SELECT ${ACL_COLS} FROM page_acl
       WHERE page_id = ANY($1) AND (subject IS NULL OR subject NOT LIKE 'device:%')
       ORDER BY page_id ASC, created_at ASC`,
      [pageIds],
    );
    const aclByPage = new Map<string, BackupPageAcl[]>();
    for (const raw of aclRows) {
      const acl = aclFromRow(raw);
      const list = aclByPage.get(acl.pageId) ?? [];
      list.push({
        subject: acl.subject,
        email: acl.email,
        issuer: acl.issuer,
        level: acl.level,
        ...(raw.under ? {under: raw.under} : {}),
        invitedBy: acl.invitedBy,
        createdAt: acl.createdAt,
      });
      aclByPage.set(acl.pageId, list);
    }
    return rows.map((row) => ({
      pageId: row.id,
      visibility: row.visibility as PageVisibility,
      ...(row.visibility_under ? {visibilityUnder: row.visibility_under} : {}),
      ...(row.own_access ? {ownAccess: true as const} : {}),
      agentEdits: row.agent_edits as AgentEditsPolicy,
      acl: aclByPage.get(row.id) ?? [],
    }));
  }

  /**
   * The ledger durability surface of a backup (LGR-15), or `undefined` when no
   * ledger is seeded. The entity rows travel as ordinary pages; this collects
   * what they cannot express: the settings rows (ids, periods, entry sequence)
   * and the FULL audit stream (verbatim — the tamper-evidence chain must survive
   * the round trip). v2 nested evidence bytes here; v3 deduplicates them into
   * the top-level complete asset manifest.
   */
  private async exportLedgerSection(): Promise<LedgerBackupSection | undefined> {
    const ids = await this.ledgerIds();
    if (!ids) return undefined;
    const settings: Record<string, unknown> = {};
    for (const key of [LEDGER_DB_SETTING_KEY, LEDGER_PERIODS_SETTING_KEY, LEDGER_ENTRY_SEQ_SETTING_KEY]) {
      const value = await this.getSetting<unknown>(key);
      if (value != null) settings[key] = value;
    }
    const audit = await this.ledger.exportAuditStream();

    return {settings, audit};
  }

  /**
   * Restore a backup, transactionally. `copy` (default) imports the pages/
   * databases as fresh copies — new ids (via {@link remapBundle}), names suffixed
   * `" (imported)"` on clash, appended below existing pages. `overwrite` upserts
   * by id, replacing pages in place. Returns counts + the old→new id map.
   *
   * `opts.actor` is recorded on the `ledger.restore` provenance event when the
   * bundle carries a ledger section; `opts.assetBudgetBytes` applies the
   * instance's asset-storage budget to restored evidence bytes (same cap the
   * upload door enforces). `opts.still` is asked once it is this import's turn.
   */
  async importBundle(req: ImportRequest, opts: {actor?: Principal; assetBudgetBytes?: number; still?: StillAllowed} = {}): Promise<ImportResult> {
    if (new Set(req.databases.map(d => d.id)).size !== req.databases.length) {
      throw new HTTPException(400, {message: 'duplicate database ids in import bundle'});
    }
    const targetInstanceId = await this.ensureInstanceId();
    const {diagnostics, installPageAccess, skippedPageAccessIds} = await preflightBackup(req, targetInstanceId);
    // ER-6: re-applying the SAME bundle must be a no-op. `copy` mode re-IDs +
    // INSERTs the whole bundle as fresh pages on every call and the route appends
    // a `space.import` edit each time, so an idempotent re-apply (a future
    // workspace-sync/restore daemon re-POSTing its bundle — the OB-241 shape one
    // level up) would otherwise duplicate the entire library and grow the edit
    // log unbounded.
    //
    // The whole import runs in ONE transaction that CLAIMS the bundle's content
    // hash FIRST. A separate `SELECT … then import` is a check-then-act race: two
    // overlapping imports of the same bundle would both see no prior row and both
    // apply (copy mode re-IDs, so there's no page-level conflict to stop the
    // second) → the library is duplicated. Claiming the key up front closes that:
    //  - winner: its `INSERT … RETURNING` yields the key → it imports, then writes
    //    the real result into the claimed row before commit.
    //  - loser: `ON CONFLICT DO NOTHING` yields no row → it re-reads the committed
    //    result and returns a no-op `deduped`. On PGlite the mutex serializes whole
    //    transactions; on real Postgres the unique-index lock on `import_log.key`
    //    makes the loser block on the winner, then dedupe. A genuinely *distinct*
    //    bundle hashes differently and imports normally.
    // C1: a library restore must never rewrite the server-managed AI usage DB.
    // A crafted overwrite bundle could otherwise re-home / rewrite its attribution
    // rows (user/cost/tokens), its restricted host page, or the database itself —
    // bypassing the `/api/pages` + `/api/databases` managed write-gates (an
    // audit-integrity tamper, even for an admin). Load the managed ids here so the
    // dispatch below can strip any bundle entry that targets them. Read from
    // `settings` BEFORE the transaction (the ids are recorded once on first AI use
    // and stable thereafter — absent, so a no-op strip, until then); reading inside
    // would re-enter the PGlite mutex the tx already holds.
    const usage = await this.usagePages();
    // LGR-3: the same restore-tamper hole applies to the ledger — an overwrite
    // bundle must never rewrite posted transactions/postings, the seeded schemas,
    // or the restricted host page. Read (cached) ids outside the tx like above.
    const ledger = await this.ledgerPages();
    const key = await bundleKey(req);
    const imported = await this.pageWriteTx(async (tx) => {
      const claim = await tx.query<{key: string}>(
        `INSERT INTO import_log (key, result) VALUES ($1, '{}'::jsonb)
         ON CONFLICT (key) DO NOTHING RETURNING key`,
        [key],
      );
      if (claim.length === 0) {
        const prior = await tx.query<{result: ImportResult | string}>('SELECT result FROM import_log WHERE key = $1', [key]);
        const recorded = parseJson<ImportResult>(prior[0]?.result, {created: 0, overwritten: 0, renamed: 0, idMap: {}});
        return {...recorded, deduped: true};
      }
      // Drop any bundle entry that targets the server-managed AI usage DB before it
      // reaches the writers — so overwrite mode can't tamper with the audit rows and
      // recordSyncedAttributionTx never credits a skipped (managed) page.
      const stripped = await this.stripManagedUsage(tx, req.pages, req.databases, usage);
      // …and any entry that targets the server-managed LEDGER (LGR-3).
      const {pages, databases} = await this.stripManagedLedger(tx, stripped.pages, stripped.databases, ledger);
      await lockAccessTree(tx);
      await opts.still?.(new PageStore(tx));
      const library = await this.libraryVisibility(tx);
      // While no page shares anything with those under it, a page's place opens nothing.
      const placeCounts = req.pageAccess?.some((access) => access.visibilityUnder || access.acl.some((acl) => acl.under))
        || (await tx.query('SELECT 1 FROM page_acl WHERE under IS NOT NULL UNION ALL SELECT 1 FROM pages WHERE visibility_under IS NOT NULL LIMIT 1')).length > 0;
      const nodes = placeCounts ? await readAccessNodes(tx, null) : null;
      const before = nodes && {nodes, access: accessOfAll(nodes, nodes.keys(), library)};
      let result =
        req.mode === 'overwrite'
          ? await this.importOverwriteTx(tx, pages, databases)
          : await this.importCopyTx(tx, pages, databases);
      if (req.assets) {
        await this.restoreAssetsTx(
          tx,
          req.assets,
          pages,
          result.idMap,
          opts.assetBudgetBytes,
          'backup v3',
          req.mode === 'overwrite',
        );
      }
      // LGR-15: the bundle's ledger durability section (audit stream, settings,
      // evidence assets). Deliberately narrow: overwrite mode only (copy re-ids
      // every page, severing the audit stream's entity references), and ONLY
      // into a library with no seeded ledger — an existing ledger keeps its
      // LGR-3 protections (the strip above already ran) and the section is
      // skipped, reported, never merged. Runs in the SAME transaction: a
      // restored book must never commit with half its history.
      if (req.ledger) {
        const outcome: LedgerRestoreOutcome =
          req.mode !== 'overwrite'
            ? 'skipped-copy-mode'
            : ledger
              ? 'skipped-existing-ledger'
              : await this.restoreLedgerSectionTx(tx, req.ledger, pages, databases, {
                actor: opts.actor,
                assetBudgetBytes: opts.assetBudgetBytes,
                bundleSha: key,
                assetCount: req.assets?.length ?? req.ledger.assets?.length ?? 0,
              });
        result = {...result, ledger: outcome};
      }
      // Apply page access LAST: ledger restore defensively re-asserts its host
      // pages restricted, then SAME-origin (or explicitly opted-in foreign)
      // source state is installed over it. A foreign/origin-less v3 bundle gets
      // the safe baseline instead so subject-keyed grants cannot cross instances.
      if (req.pageAccess) {
        if (installPageAccess) await this.restorePageAccessTx(tx, req.pageAccess, result.idMap);
        else await this.restrictRestoredPageAccessTx(tx, req.pageAccess, result.idMap);
      }
      if (skippedPageAccessIds.size > 0) {
        await this.restrictRestoredPageIdsTx(tx, skippedPageAccessIds, result.idMap);
      }
      if (before) {
        const covered = [...(req.pageAccess ?? []).map((access) => access.pageId), ...skippedPageAccessIds].flatMap((id) => result.idMap[id] ?? []);
        await keepImportClosed(tx, before, new Set(covered), library);
      }
      if (diagnostics.length > 0) result = {...result, diagnostics};
      // OB-170: a page may carry verified per-block authorship from the instance it
      // was authored on. Credit that as a `synced` edit-log entry — in the SAME
      // transaction so a crash can't leave the claimed key committed without its
      // attribution (which a later re-apply would then skip as `deduped`, losing it).
      await this.recordSyncedAttributionTx(tx, pages, result.idMap);
      await tx.query('UPDATE import_log SET result = $2::jsonb WHERE key = $1', [key, JSON.stringify(result)]);
      return result;
    });
    if (!imported.deduped) this.bumpAccess(); // it may have moved pages, or changed who they are shared with
    return imported;
  }

  /** Credit the carried verified author of each imported page (OB-170), on the
   *  import transaction so attribution commits atomically with the pages. */
  private async recordSyncedAttributionTx(tx: Db, pages: StoredPage[], idMap: Record<string, string>): Promise<void> {
    for (const p of pages) {
      const subject = latestSnapshotAuthor(p.data);
      if (!subject) continue;
      const pageId = idMap[p.id] ?? p.id;
      // ER-6: skip when an identical `page.synced` credit already exists for this
      // (page, subject). The bundle-level content hash already makes re-applying
      // the same bundle a no-op; this is the second line of defence so that
      // re-importing *overlapping* pages by id (overwrite mode, or a partly-changed
      // re-export) can't pile up duplicate attribution rows for the same author.
      const seen = await tx.query<{id: string}>(
        `SELECT id FROM edit_log
         WHERE page_id = $1 AND author_subject = $2 AND kind = 'page.synced' LIMIT 1`,
        [pageId, subject],
      );
      if (seen.length > 0) continue;
      await this.logEditOn(tx, {
        pageId,
        author: {
          kind: 'user',
          subject,
          issuer: subject.includes('#') ? subject.slice(0, subject.indexOf('#')) : '',
          name: '',
          verifiedVia: 'synced',
        },
        kind: 'page.synced',
        summary: 'attributed from a synced edit',
      });
    }
  }

  /**
   * Strip every bundle entry that targets the server-managed AI usage DB (C1),
   * mirroring {@link AiUsageLog.isManagedPage} against the CURRENT store state (not
   * the bundle's own untrusted claim). Dropped are:
   *  - the usage DB's restricted host page (by id);
   *  - any page CLAIMING to belong to the usage DB (`databaseId === usageDbId`) —
   *    an overwrite bundle could otherwise inject a forged attribution row;
   *  - any page whose id currently IS an attribution row (its stored `database_id`
   *    is the usage DB) — even when the bundle re-homes it elsewhere, so a rewrite /
   *    detach of a real row is blocked;
   *  - the usage database itself (by id), so its schema (managed marker, retention)
   *    and host page can't be re-homed.
   * A normal (non-managed) page/database in the same bundle is untouched, and when
   * no usage DB is seeded this is a no-op. Server-internal writes (seed, attribution,
   * the auto-expiry sweep) never flow through import, so they stay unaffected.
   */
  private async stripManagedUsage(
    tx: Db,
    pages: StoredPage[],
    databases: StoredDatabase[],
    usage: ManagedPages | null,
  ): Promise<{pages: StoredPage[]; databases: StoredDatabase[]}> {
    if (!usage) return {pages, databases};
    const kept: StoredPage[] = [];
    for (const p of pages) {
      if (usage.databases.has(p.databaseId)) continue;
      if (await usage.hasPage(tx, p.id)) continue;
      kept.push(p);
    }
    return {pages: kept, databases: databases.filter((d) => !usage.databases.has(d.id))};
  }

  /**
   * LGR-3 twin of {@link stripManagedUsage}: drop every bundle entry that targets
   * the server-managed ledger. A no-op until the ledger is seeded.
   *
   * SECURITY (LGR-3 F1 — the ledger-erasure cascade). `importOverwriteTx` writes
   * `parent_id`/`database_id` from the bundle verbatim, and BOTH columns are
   * `ON DELETE CASCADE`. An earlier version skipped only the ledger ROOT page and
   * pages carrying a ledger `database_id` — but the four per-database HOST pages
   * have `database_id IS NULL`, so they passed straight through. Re-homing one
   * (new `parent_id` under an attacker page, or a new `database_id` on an
   * attacker database) then made a perfectly ordinary delete-and-purge — or a
   * `DELETE /api/databases/:id` — hard-cascade the host away, taking its database
   * and EVERY posting row with it: the transaction rows survived reading
   * `state:'posted'` with `postings: []`, and the audit log recorded nothing. The
   * books could be silently emptied through a route that never touches the ledger.
   *
   * So the skip-set is now ALL FIVE ledger host pages, and a bundle page is also
   * dropped when it would ATTACH itself to (or re-home onto) any ledger page or
   * database — an attacker page parented under a ledger page can't be used to
   * drag ledger rows into a foreign cascade, and no bundle entry can re-point a
   * ledger row's membership.
   */
  private async stripManagedLedger(
    tx: Db,
    pages: StoredPage[],
    databases: StoredDatabase[],
    ledger: ManagedPages | null,
  ): Promise<{pages: StoredPage[]; databases: StoredDatabase[]}> {
    if (!ledger) return {pages, databases};
    const kept: StoredPage[] = [];
    for (const p of pages) {
      // Never rewritten: the root + the four per-database hosts (the ones that
      // carry no `database_id`).
      if (ledger.hosts.has(p.id)) continue;
      if (ledger.databases.has(p.databaseId)) continue;
      // Attaching a foreign page UNDER a ledger page (or claiming a ledger page
      // as its parent) is refused too: it would splice attacker-controlled rows
      // into the ledger subtree. NOTE the `tx` — querying the outer handle from
      // inside this transaction deadlocks the process (see isLedgerPageOn).
      if (p.parentId && (await this.isLedgerPageOn(tx, ledger, p.parentId))) continue;
      if (await ledger.hasRow(tx, p.id)) continue;
      kept.push(p);
    }
    // A ledger database can neither be rewritten nor re-homed onto ANY ledger
    // page — host or row. (Claiming a ROW as `pageId` has no erasure path today,
    // since `deleteDatabase` never touches the host page and ledger rows can't
    // be trashed or purged; refused anyway so the import door and the runtime
    // guards agree rather than relying on that reasoning staying true.)
    const keptDatabases: StoredDatabase[] = [];
    for (const d of databases) {
      if (ledger.databases.has(d.id)) continue;
      if (await this.isLedgerPageOn(tx, ledger, d.pageId)) continue;
      keptDatabases.push(d);
    }
    return {pages: kept, databases: keptDatabases};
  }

  /** Restore a verified asset corpus and rebuild reachability from its manifest. */
  private async restoreAssetsTx(
    tx: Db,
    assets: BackupAsset[],
    pages: StoredPage[],
    idMap: Record<string, string>,
    budget: number | undefined,
    context: string,
    replaceRefs: boolean,
  ): Promise<void> {
    const bundlePageIds = new Set(pages.map((page) => page.id));
    if (replaceRefs) {
      const targetPageIds = [...bundlePageIds]
        .map((sourcePageId) => idMap[sourcePageId])
        .filter((pageId): pageId is string => typeof pageId === 'string');
      if (targetPageIds.length > 0) {
        // Overwrite restores replace the page documents, so their reachability
        // edges must be replaced too. Leaving old edges behind makes a removed
        // restored image permanently block GC even after no document uses it.
        await tx.query('DELETE FROM asset_refs WHERE page_id = ANY($1)', [targetPageIds]);
      }
    }
    for (const asset of assets) {
      if (typeof asset.id !== 'string' || !ASSET_ID_RE.test(asset.id) || typeof asset.bytesBase64 !== 'string') {
        throw new BackupFormatError(`invalid ${context}: malformed asset entry`);
      }
      const bytes = decodeBackupBase64(asset.bytesBase64, asset.id);
      if (bytes.byteLength > DEFAULT_MAX_ASSET_BYTES) {
        throw new BackupFormatError(
          `invalid ${context}: asset ${asset.id} is ${bytes.byteLength} bytes — over the ${DEFAULT_MAX_ASSET_BYTES}-byte asset cap`,
        );
      }
      if (Number(asset.size) !== bytes.byteLength) {
        throw new BackupFormatError(
          `invalid ${context}: asset ${asset.id} declares ${String(asset.size)} bytes but contains ${bytes.byteLength}`,
        );
      }
      const actual = await assetHash(bytes);
      if (actual !== asset.id) {
        throw new BackupFormatError(`invalid ${context}: asset ${asset.id} bytes hash to ${actual}`);
      }
      const mime = safeBackupMime(asset.mime, asset.id);
      if (budget != null && budget >= 0) {
        const inserted = await tx.query<{id: string}>(
          `INSERT INTO assets (id, bytes, mime, size)
           SELECT $1, $2, $3, $4
           WHERE EXISTS (SELECT 1 FROM assets WHERE id = $1)
              OR COALESCE((SELECT SUM(size) FROM assets), 0) + $5::bigint <= $6::bigint
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [asset.id, Buffer.from(bytes), mime, bytes.byteLength, bytes.byteLength, budget],
        );
        if (inserted.length === 0) {
          const exists = await tx.query<{one: number}>('SELECT 1 AS one FROM assets WHERE id = $1', [asset.id]);
          if (exists.length === 0) {
            throw new BackupFormatError(
              `invalid ${context} restore: storing asset ${asset.id} (${bytes.byteLength} bytes) would exceed the ${budget}-byte asset storage budget`,
            );
          }
        }
      } else {
        await tx.query(
          `INSERT INTO assets (id, bytes, mime, size) VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO NOTHING`,
          [asset.id, Buffer.from(bytes), mime, bytes.byteLength],
        );
      }
      for (const sourcePageId of asset.refs ?? []) {
        if (typeof sourcePageId !== 'string' || !bundlePageIds.has(sourcePageId)) continue;
        const targetPageId = idMap[sourcePageId];
        if (!targetPageId) continue;
        await tx.query(
          `INSERT INTO asset_refs (asset_id, page_id)
           SELECT $1, id FROM pages WHERE id = $2
           ON CONFLICT (asset_id, page_id) DO NOTHING`,
          [asset.id, targetPageId],
        );
      }
    }
  }

  /** Replace the imported pages' stored visibility, policy, and ACL rows exactly. */
  private async restorePageAccessTx(
    tx: Db,
    manifest: BackupPageAccess[],
    idMap: Record<string, string>,
  ): Promise<void> {
    for (const access of manifest) {
      const targetPageId = idMap[access.pageId];
      if (!targetPageId) continue; // a managed target stripped by the import guard
      await tx.query(
        'UPDATE pages SET visibility = $2, agent_edits = $3, visibility_under = $4, own_access = $5 WHERE id = $1',
        [targetPageId, access.visibility, access.agentEdits, access.visibilityUnder ?? null, access.ownAccess === true],
      );
      await tx.query('DELETE FROM page_acl WHERE page_id = $1', [targetPageId]);
      for (const acl of access.acl) {
        await tx.query(
          `INSERT INTO page_acl (page_id, subject, email, issuer, level, invited_by, created_at, under)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [targetPageId, acl.subject, acl.email, acl.issuer, acl.level, acl.invitedBy, acl.createdAt, acl.under ?? null],
        );
      }
    }
  }

  /** Safe access baseline for an origin-less/foreign v3 restore. */
  private async restrictRestoredPageAccessTx(
    tx: Db,
    manifest: BackupPageAccess[],
    idMap: Record<string, string>,
  ): Promise<void> {
    for (const access of manifest) {
      const targetPageId = idMap[access.pageId];
      if (!targetPageId) continue; // a managed target stripped by the import guard
      await tx.query(
        'UPDATE pages SET visibility = \'restricted\', visibility_under = NULL, own_access = false, agent_edits = \'suggest\' WHERE id = $1',
        [targetPageId],
      );
      await tx.query('DELETE FROM page_acl WHERE page_id = $1', [targetPageId]);
    }
  }

  /** Safe baseline for pages whose access row could not be captured consistently. */
  private async restrictRestoredPageIdsTx(
    tx: Db,
    sourcePageIds: Iterable<string>,
    idMap: Record<string, string>,
  ): Promise<void> {
    for (const sourcePageId of sourcePageIds) {
      const targetPageId = idMap[sourcePageId];
      if (!targetPageId) continue; // a managed target stripped by the import guard
      await tx.query(
        'UPDATE pages SET visibility = \'restricted\', visibility_under = NULL, own_access = false, agent_edits = \'suggest\' WHERE id = $1',
        [targetPageId],
      );
      await tx.query('DELETE FROM page_acl WHERE page_id = $1', [targetPageId]);
    }
  }

  /**
   * Apply a bundle's {@link LedgerBackupSection} inside the import transaction
   * (LGR-15). Precondition held by the caller: overwrite mode (plus a fast-path
   * no-existing-ledger check — RE-VERIFIED in here, see below).
   *
   * The section is UNTRUSTED input (instance-admin gated, but a crafted file is
   * still a crafted file), so the door is checked in this order:
   *
   *  1. MEMBERSHIP, not mere existence (S2): every id the section claims must
   *     be a page/database THIS request's post-strip bundle carried — checked
   *     against the arrays, never against the target's tables, so a section can
   *     never conscript a victim's existing database into "being the ledger"
   *     (arming the write guards against its owner). A section without its own
   *     rows is `skipped-incomplete`, never half-applied.
   *  2. STREAM SHAPE: non-empty, strictly-ascending unique seqs, every action
   *     interpretable by this build, and the FIRST event `ledger.init` — a
   *     history with no genesis is not a history.
   *  3. CHAIN VERIFICATION (S4): `verifyLedgerAuditChain` over the whole
   *     stream, REFUSED when broken — the restore door must not install a
   *     stream the documented tamper check would reject.
   *  4. CLAIM, in-transaction (S3): the caller's no-existing-ledger check reads
   *     pre-transaction state (TOCTOU); here the `ledgerDb` settings row is
   *     CLAIMED (`ON CONFLICT DO NOTHING RETURNING` — the `import_log` shape),
   *     then the audit-chain advisory lock is taken (same order as `doSeed`:
   *     settings first, then lock — one order everywhere, no deadlock cycle)
   *     and `ledger_audit` must be EMPTY. Losing either check is a typed
   *     `skipped-existing-ledger`, never a unique-index 500.
   *  5. VISIBILITY (S1): the five ledger host pages are re-asserted
   *     `restricted`, mirroring `doSeed` — `visibility` is a column, not part
   *     of `StoredPage`, so without this a restored ledger landed `inherit`
   *     and any member could read the books the source library denied them.
   *  6. ASSETS through the upload door's controls (S5): mime sanitized against
   *     the SAME allowlist as `safeAssetMime`, the per-asset byte cap enforced,
   *     the storage budget applied via the same guarded insert as `putAsset`,
   *     bytes re-hashed against the claimed id, and refs attached ONLY to pages
   *     this bundle carried.
   *  7. PROVENANCE (S6): a `ledger.restore` event is appended ON TOP of the
   *     restored tail — chained from it — naming the actor and the bundle's
   *     content hash, so an installed history is bracketed by an attributable
   *     event. Its afterHash derives from its own payload (the verifier
   *     re-derives it, like `ledger.autoExportPath`).
   *
   * What it deliberately does NOT do: judge the restored history's TRUTH. The
   * hashes are internally consistent or the door refuses; whether they match
   * the restored rows is the LGR-7 verifier's job (`GET /api/ledger/verify` —
   * the runbook's mandatory last step, and what the restore CI asserts). A
   * consistent forger with a fabricated-but-well-formed history is undetectable
   * by construction — restoring a bundle is trusting its author (runbook).
   */
  private async restoreLedgerSectionTx(
    tx: Db,
    section: LedgerBackupSection,
    pages: StoredPage[],
    databases: StoredDatabase[],
    opts: {actor?: Principal; assetBudgetBytes?: number; bundleSha: string; assetCount: number},
  ): Promise<LedgerRestoreOutcome> {
    // 1. Shape + MEMBERSHIP (against this request's post-strip bundle arrays).
    const rawIds = section.settings?.[LEDGER_DB_SETTING_KEY] as Partial<LedgerIds> | undefined;
    const hostPages = rawIds?.hostPages;
    const pageIds = [rawIds?.hostPageId, hostPages?.accounts, hostPages?.transactions, hostPages?.postings, hostPages?.reconciliations];
    const dbIds = [rawIds?.accounts, rawIds?.transactions, rawIds?.postings, rawIds?.reconciliations];
    const allStrings = [...pageIds, ...dbIds].every((id): id is string => typeof id === 'string' && id.length > 0);
    if (!rawIds || !allStrings) return 'skipped-incomplete';
    const bundlePageIds = new Set(pages.map((p) => p.id));
    const bundleDbIds = new Set(databases.map((d) => d.id));
    if (!pageIds.every((id) => bundlePageIds.has(id as string))) return 'skipped-incomplete';
    if (!dbIds.every((id) => bundleDbIds.has(id as string))) return 'skipped-incomplete';

    // 2. Stream shape. A ledger's history opens with its genesis event.
    const events = [...section.audit].sort((a, b) => Number(a.seq) - Number(b.seq));
    if (events.length === 0 || events[0].action !== 'ledger.init') return 'skipped-incomplete';
    let prevSeq = 0;
    for (const ev of events) {
      const seq = Number(ev.seq);
      if (!Number.isSafeInteger(seq) || seq <= prevSeq) {
        throw new Error(`invalid ledger backup: audit seq ${String(ev.seq)} is not strictly ascending`);
      }
      prevSeq = seq;
      if (!(LEDGER_AUDIT_ACTIONS as readonly string[]).includes(ev.action)) {
        throw new Error(`invalid ledger backup: unknown audit action ${JSON.stringify(ev.action)}`);
      }
      if (typeof ev.id !== 'string' || ev.id.length === 0) {
        throw new Error(`invalid ledger backup: audit seq ${seq} has no event id`);
      }
    }

    // 3. The tamper-evidence chain must verify BEFORE anything is installed.
    const chain = await verifyLedgerAuditChain(events);
    if (!chain.ok) {
      throw new Error(
        `invalid ledger backup: audit hash chain broken at seq ${chain.brokenAtSeq ?? '?'} — ${chain.reason ?? 'unverifiable'}; refusing to install a stream the tamper check rejects`,
      );
    }

    // 4. CLAIM the ledger in-transaction (settings row first, then the chain
    // lock — doSeed's order), and require an EMPTY audit table.
    const claim = await tx.query<{key: string}>(
      `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO NOTHING RETURNING key`,
      [LEDGER_DB_SETTING_KEY, JSON.stringify(section.settings[LEDGER_DB_SETTING_KEY])],
    );
    if (claim.length === 0) return 'skipped-existing-ledger';
    await tx.query('SELECT pg_advisory_xact_lock($1)', [LEDGER_AUDIT_CHAIN_LOCK]);
    const existingAudit = await tx.query<{seq: number}>('SELECT seq FROM ledger_audit LIMIT 1');
    if (existingAudit.length > 0) return 'skipped-existing-ledger';

    for (const key of [LEDGER_PERIODS_SETTING_KEY, LEDGER_ENTRY_SEQ_SETTING_KEY]) {
      const value = section.settings[key];
      if (value == null) continue;
      await tx.query(
        `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [key, JSON.stringify(value)],
      );
    }

    for (const ev of events) {
      await tx.query(
        `INSERT INTO ledger_audit (seq, id, actor_subject, actor_name, action, entity_ids, payload, before_hash, after_hash, prev_hash, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)`,
        [
          Number(ev.seq),
          ev.id,
          typeof ev.actorSubject === 'string' ? ev.actorSubject : '',
          typeof ev.actorName === 'string' ? ev.actorName : '',
          ev.action,
          JSON.stringify(Array.isArray(ev.entityIds) ? ev.entityIds : []),
          JSON.stringify(ev.payload ?? {}),
          typeof ev.beforeHash === 'string' ? ev.beforeHash : null,
          typeof ev.afterHash === 'string' ? ev.afterHash : null,
          typeof ev.prevHash === 'string' ? ev.prevHash : null,
          ev.createdAt,
        ],
      );
    }
    // Advance the BIGSERIAL past the restored tail so the next append never
    // collides with a restored seq.
    await tx.query(
      'SELECT setval(pg_get_serial_sequence(\'ledger_audit\', \'seq\'), (SELECT COALESCE(MAX(seq), 1) FROM ledger_audit))',
    );

    // 5. Re-assert the seed-time visibility posture (mirrors doSeed): the five
    // ledger host pages are `restricted`, always — the bundle does not carry
    // the `visibility` column, and `inherit` would hand the books to `members`.
    await tx.query('UPDATE pages SET visibility = \'restricted\' WHERE id = ANY($1)', [pageIds]);

    // 6. Evidence assets, through the upload door's controls.
    for (const asset of section.assets ?? []) {
      if (typeof asset.id !== 'string' || !/^[0-9a-f]{64}$/.test(asset.id) || typeof asset.bytesBase64 !== 'string') {
        throw new Error('invalid ledger backup: malformed evidence asset entry');
      }
      const bytes = Uint8Array.from(Buffer.from(asset.bytesBase64, 'base64'));
      if (bytes.byteLength > DEFAULT_MAX_ASSET_BYTES) {
        throw new Error(`invalid ledger backup: asset ${asset.id} is ${bytes.byteLength} bytes — over the ${DEFAULT_MAX_ASSET_BYTES}-byte asset cap the upload door enforces`);
      }
      const actual = await assetHash(bytes);
      if (actual !== asset.id) {
        throw new Error(`invalid ledger backup: asset ${asset.id} bytes hash to ${actual} — refusing to store bytes under a hash they do not answer to`);
      }
      // The SAME mime discipline as the upload door's `safeAssetMime` (app.ts),
      // against the same sdk allowlist: control characters refuse the bundle
      // (header-injection shape — nothing legitimate produces one); anything
      // not an allowlisted image or audio stores as octet-stream, which nosniff +
      // attachment disposition can never execute. Without this, a bundle could
      // plant `text/html` bytes an image block then serves from the app origin.
      const rawMime = typeof asset.mime === 'string' ? asset.mime : '';
      // eslint-disable-next-line no-control-regex -- intentionally rejecting control chars (CR/LF/NUL/etc)
      if (/[\u0000-\u001f\u007f]/.test(rawMime)) {
        throw new Error(`invalid ledger backup: asset ${asset.id} carries a control character in its mime`);
      }
      const base = rawMime.split(';', 1)[0].trim().toLowerCase();
      const mime = ASSET_MIMES.has(base) ? base : 'application/octet-stream';
      // The budget-guarded insert `putAsset` uses, on THIS transaction: the row
      // lands only if the content already exists (dedup) or the running total
      // plus this asset stays within budget. See putAsset for the $5/$6 note.
      const budget = opts.assetBudgetBytes;
      if (budget != null && budget >= 0) {
        const inserted = await tx.query<{id: string}>(
          `INSERT INTO assets (id, bytes, mime, size)
           SELECT $1, $2, $3, $4
           WHERE EXISTS (SELECT 1 FROM assets WHERE id = $1)
              OR COALESCE((SELECT SUM(size) FROM assets), 0) + $5::bigint <= $6::bigint
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [asset.id, Buffer.from(bytes), mime, bytes.byteLength, bytes.byteLength, budget],
        );
        if (inserted.length === 0) {
          const exists = await tx.query<{one: number}>('SELECT 1 AS one FROM assets WHERE id = $1', [asset.id]);
          if (exists.length === 0) {
            throw new Error(`invalid ledger backup restore: storing evidence asset ${asset.id} (${bytes.byteLength} bytes) would exceed the ${budget}-byte asset storage budget`);
          }
        }
      } else {
        await tx.query(
          `INSERT INTO assets (id, bytes, mime, size) VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO NOTHING`,
          [asset.id, Buffer.from(bytes), mime, bytes.byteLength],
        );
      }
      for (const pageId of asset.refs ?? []) {
        // Refs attach ONLY to pages THIS bundle carried (S5) — a section must
        // not be able to hang its assets off a victim's existing pages — and
        // only where the row exists post-import (no dangling FK); ON CONFLICT
        // keeps re-restores idempotent.
        if (typeof pageId !== 'string' || !bundlePageIds.has(pageId)) continue;
        await tx.query(
          `INSERT INTO asset_refs (asset_id, page_id)
           SELECT $1, id FROM pages WHERE id = $2
           ON CONFLICT (asset_id, page_id) DO NOTHING`,
          [asset.id, pageId],
        );
      }
    }

    // 7. Provenance: bracket the installed history with an attributable event,
    // chained from the restored tail. afterHash derives from the payload
    // through the ONE shared shape (`ledgerRestorePayloadContent` — the same
    // function the verifier re-derives with and the LX-4 section restore
    // writes with; for this three-field payload the projection is the
    // identity, so pre-existing events verify unchanged); prev_hash is the
    // tail event's canonical hash — the same digest `appendAuditTx` computes
    // from the raw row.
    const restorePayload = {
      bundleSha: opts.bundleSha,
      auditEvents: events.length,
      assets: opts.assetCount,
    };
    const afterHash = await assetHash(new TextEncoder().encode(canonicalLedgerJson(ledgerRestorePayloadContent(restorePayload))));
    const prevHash = await ledgerAuditEventHash(events[events.length - 1]);
    await tx.query(
      `INSERT INTO ledger_audit (id, actor_subject, actor_name, action, entity_ids, payload, before_hash, after_hash, prev_hash)
       VALUES ($1, $2, $3, 'ledger.restore', '[]'::jsonb, $4::jsonb, NULL, $5, $6)`,
      [randomUUID(), opts.actor?.subject ?? '', opts.actor?.name ?? '', JSON.stringify(restorePayload), afterHash, prevHash],
    );
    return 'restored';
  }

  private async importCopyTx(tx: Db, pages: StoredPage[], databases: StoredDatabase[]): Promise<ImportResult> {
    const {pages: rp, databases: rd, idMap} = remapBundle(pages, databases, randomUUID);
    let renamed = 0;
    const taken = new Set<string>();
    const names = new Map<string, string | null>();
    for (const p of rp) {
      if (!p.name) {
        names.set(p.id, null);
        continue;
      }
      const free = await freeName(tx, p.name, taken, 'imported');
      if (free !== p.name) renamed += 1;
      taken.add(free);
      names.set(p.id, free);
    }
    // Insert pages first (parent_id/database_id deferred so the FKs resolve).
    // Copy mode appends the import BELOW existing pages (1_000_000 + i keeps the
    // bundle's relative order); a bundle-carried `position` (LGR-15) is offset,
    // not taken verbatim, so imported copies never interleave existing siblings.
    let i = 0;
    for (const p of rp) {
      await tx.query(
        `INSERT INTO pages (id, name, data, properties, position, created_at, updated_at)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, now())`,
        [p.id, names.get(p.id) ?? null, JSON.stringify(p.data), JSON.stringify(p.properties ?? {}), 1_000_000 + (typeof p.position === 'number' && Number.isFinite(p.position) ? p.position : i), p.createdAt],
      );
      i += 1;
    }
    for (const d of rd) {
      await tx.query(
        'INSERT INTO databases (id, page_id, name, schema, updated_at) VALUES ($1, $2, $3, $4::jsonb, now())',
        [d.id, d.pageId, d.name, JSON.stringify(d.schema)],
      );
    }
    for (const p of rp) {
      if (p.parentId || p.databaseId) {
        await tx.query('UPDATE pages SET parent_id = $2, database_id = $3 WHERE id = $1', [p.id, p.parentId, p.databaseId]);
      }
    }
    // Only new content is guarded: restoring an existing page remains an
    // admin backup exemption. Validate after all bundle links are installed so
    // a parent restored by this same bundle is live before we check it.
    await this.assertImportedPagesLiveTx(tx, rp, rd, rp.map(p => p.id), rd.flatMap(d => d.pageId ? [d.pageId] : []));
    return {created: rp.length, overwritten: 0, renamed, idMap};
  }

  private async importOverwriteTx(tx: Db, pages: StoredPage[], databases: StoredDatabase[]): Promise<ImportResult> {
    let created = 0;
    const newPages: string[] = [];
    const newHosts: string[] = [];
    let overwritten = 0;
    const idMap: Record<string, string> = {};
    const taken = new Set<string>();
    for (const p of pages) {
      idMap[p.id] = p.id;
      const existing = await tx.query<PageRow>('SELECT * FROM pages WHERE id = $1 FOR NO KEY UPDATE', [p.id]);
      const prior = existing[0] ? pageFromRow(existing[0]) : null;
      const imported = await canonicalImportContent(p.id, prior?.contentEpoch, p.data);
      const identical = !!prior && samePageContent(refreshProjection(prior.data), imported);
      const patched = prior && !identical ? patchPageContent(prior, imported) : null;
      const content = identical ? prior!.data : patched ?? (prior ? mergePageContent(prior, imported, true) : imported);
      if (existing.length > 0) overwritten += 1;
      else {created += 1; newPages.push(p.id);}
      // Keep the page's own name; suffix only if a *different* live page holds it.
      const name = prior && prior.name === p.name ? prior.name : p.name ? await freeName(tx, p.name, taken, 'imported', p.id) : null;
      if (name) taken.add(name);
      // Overwrite restores IN PLACE, so a bundle-carried `position` (LGR-15) is
      // taken verbatim — for ledger posting rows it is load-bearing (posting
      // order feeds the audited content hash); COALESCE keeps a v1 bundle's
      // pages at the column default / their existing spot.
      const position = typeof p.position === 'number' && Number.isFinite(p.position) ? p.position : null;
      await tx.query(
        `INSERT INTO pages (id, name, data, properties, position, created_at, updated_at)
         VALUES ($1, $2, $3::jsonb, $4::jsonb, COALESCE($6, 0), $5, now())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name, data = EXCLUDED.data, properties = EXCLUDED.properties, content_epoch = CASE WHEN $7 THEN pages.content_epoch ELSE -1 END,
           position = COALESCE($6, pages.position),
           deleted_at = NULL, trash_batch_id = NULL, updated_at = now()
         WHERE pages.name IS DISTINCT FROM EXCLUDED.name OR pages.data IS DISTINCT FROM EXCLUDED.data
            OR pages.properties IS DISTINCT FROM EXCLUDED.properties OR pages.position IS DISTINCT FROM COALESCE($6,pages.position)
            OR pages.deleted_at IS NOT NULL OR pages.trash_batch_id IS NOT NULL`,
        [p.id, name, JSON.stringify(content), JSON.stringify(p.properties ?? {}), p.createdAt, position, identical || !!patched],
      );
    }
    for (const d of databases) {
      const exists = await tx.query('SELECT id FROM databases WHERE id = $1', [d.id]);
      if (!exists.length && d.pageId) newHosts.push(d.pageId);
      await tx.query(
        `INSERT INTO databases (id, page_id, name, schema, updated_at, rev)
         VALUES ($1, $2, $3, $4::jsonb, now(), $5)
         ON CONFLICT (id) DO UPDATE SET page_id = EXCLUDED.page_id, name = EXCLUDED.name, schema = EXCLUDED.schema, updated_at = now()`,
        [d.id, d.pageId, d.name, JSON.stringify(d.schema),
          d.rev && Number.isSafeInteger(d.rev) && d.rev > 0 && d.rev < Number.MAX_SAFE_INTEGER ? d.rev + 1 : 2],
      );
    }
    for (const p of pages) {
      await tx.query('UPDATE pages SET parent_id = $2, database_id = $3 WHERE id = $1', [p.id, p.parentId, p.databaseId]);
    }
    await this.assertImportedPagesLiveTx(tx, pages, databases, newPages, newHosts);
    return {created, overwritten, renamed: 0, idMap};
  }

  /** Bundle pages are already inserted/restored and write-locked. Walk their
   * in-memory edges once; only roots and external boundaries need SQL ancestry
   * pins. Starting at new content preserves the existing-content exemption. */
  private async assertImportedPagesLiveTx(tx: Db, pages: StoredPage[], databases: StoredDatabase[], newPages: string[], newHosts: string[]): Promise<void> {
    if (!newPages.length && !newHosts.length) return;
    const byId = new Map(pages.map(p => [p.id, p]));
    const hosts = new Map<string, string | null>(databases.map(d => [d.id, d.pageId]));
    const externalDatabases = [...new Set(pages.flatMap(p => p.databaseId && !hosts.has(p.databaseId) ? [p.databaseId] : []))];
    if (externalDatabases.length) for (const d of await tx.query<{id: string; page_id: string | null}>(
      'SELECT id, page_id FROM databases WHERE id = ANY($1::uuid[])', [externalDatabases],
    )) hosts.set(d.id, d.page_id);
    // Track whether each boundary was reached from a new page (preferred)
    // or is itself the host of a new database. Keep at most two visits per id.
    const pending = [...newHosts.map(id => ({id, containing: false})), ...newPages.map(id => ({id, containing: true}))];
    const visited = new Set<string>(), boundaries = new Map<string, boolean>();
    while (pending.length) {
      const {id, containing} = pending.pop()!;
      const key = `${id}:${containing}`;
      if (visited.has(key)) continue;
      visited.add(key);
      const page = byId.get(id);
      if (!page) {boundaries.set(id, containing || boundaries.get(id) === true); continue;}
      const host = page.databaseId ? hosts.get(page.databaseId) : null;
      if (!page.parentId && !host) boundaries.set(id, containing || boundaries.get(id) === true);
      if (page.parentId) pending.push({id: page.parentId, containing: true});
      if (host) pending.push({id: host, containing: true});
    }
    if (!boundaries.size) return; // A closed bundle cycle contains only live imported pages.
    const rows = await tx.query<{id: string; deleted_at: unknown; containing: boolean}>(`/* dependency-indexes */ WITH RECURSIVE ancestors(id, containing) AS (
      SELECT id, containing FROM jsonb_to_recordset($1::jsonb) AS boundary(id uuid, containing boolean)
      UNION SELECT edge.id, true FROM ancestors a
      JOIN LATERAL (SELECT parent_id, database_id FROM pages WHERE id = a.id OFFSET 0) p ON true
      LEFT JOIN LATERAL (SELECT page_id FROM databases WHERE id = p.database_id OFFSET 0) d ON true
      CROSS JOIN LATERAL (VALUES (p.parent_id), (d.page_id)) edge(id) WHERE edge.id IS NOT NULL
    ) SELECT p.id, p.deleted_at, a.containing FROM ancestors a
      JOIN LATERAL (SELECT id, deleted_at FROM pages WHERE id = a.id OFFSET 0) p ON true
      ORDER BY p.id FOR KEY SHARE OF p`, [JSON.stringify([...boundaries].map(([id, containing]) => ({id, containing})))]);
    const trashed = rows.filter(row => row.deleted_at != null);
    if (trashed.length) throw new PageTrashedError(trashed.some(row => row.containing));
  }

  /**
   * Re-import a page from the on-disk book mirror (OB-135/OB-136), with
   * **DB-wins** conflict handling (the DB is canonical; the disk is a derived
   * mirror). `base` is the DB `updatedAt` the file was rendered from (carried in
   * the file); `data` is the file's content.
   *
   *  - Page missing from the DB → recreate it from the file (a restored backup
   *    or a file dropped in) at the top level, keeping its id.
   *  - File content identical to the DB → `unchanged` (our own write-through
   *    echo, or an unmodified re-sync).
   *  - DB strictly newer than the file's base → **conflict**: never overwrite
   *    pglite; instead import the file as a new `"(conflicted copy <ts>)"` page
   *    so nothing is silently lost.
   *  - Otherwise (the file carries a newer/external edit, DB untouched since) →
   *    apply it to the existing page.
   *
   * **Convergence invariant (OB-241 / ER-4):** one external divergence ⇒ at most
   * one conflict copy per (page-id, content). A cloud-sync daemon that re-applies
   * the *same* stale-base file forever reuses its existing copy (idempotent), so
   * the re-import loop settles; only a *distinct* divergent edit earns a new copy.
   * {@link copiesMinted} counts just the new mints, and the mirror caps them per
   * page-id within a window so a regression can't silently re-open the storm.
   */
  async importBookPage(
    record: {id: string; name: string | null; data: PageSnapshot},
    base: string,
    nowIso: string = new Date().toISOString(),
  ): Promise<{action: 'created' | 'updated' | 'conflict' | 'unchanged'; page: StoredPage}> {
    // LGR-3: ledger pages are DB-canonical, ALWAYS. A divergent (or crafted)
    // mirror file must never rewrite one — report it unchanged so the mirror
    // loop settles by re-rendering the canonical bytes back to disk. Checked
    // BEFORE the transaction (the PGlite mutex is held inside it).
    if (await this.isLedgerPage(record.id)) {
      const canonical = await this.getPage(record.id);
      if (canonical) return {action: 'unchanged', page: canonical};
    }
    return this.pageWriteTx(async (tx) => {
      await this.assertRowHostLiveTx(tx, record.id);
      const existingRows = await tx.query<PageRow>(
        `SELECT id, rev, content_epoch, name, data, database_id, parent_id, properties, created_at, updated_at,
           (SELECT id FROM databases WHERE page_id = pages.id) AS hosted_database_id
         FROM pages WHERE id = $1 AND deleted_at IS NULL FOR NO KEY UPDATE`,
        [record.id],
      );

      const current = existingRows.length ? pageFromRow(existingRows[0]) : null;
      const decision = mirrorImportDecision(current, record.data, base);
      // Not in the DB: recreate from the file (restored backup / dropped-in file).
      if (!current) {
        const taken = new Set<string>();
        const name = record.name ? await freeName(tx, record.name, taken, 'imported') : null;
        const inserted = await tx.query<PageRow>(
          `INSERT INTO pages (id, name, data, position, updated_at)
           VALUES ($1, $2, $3::jsonb,
             (SELECT COALESCE(MAX(position), -1) + 1 FROM pages WHERE parent_id IS NULL), now())
           ON CONFLICT (id) DO NOTHING
           RETURNING id, rev, content_epoch, name, data, database_id, parent_id, properties, created_at, updated_at,
             (SELECT id FROM databases WHERE page_id = pages.id) AS hosted_database_id`,
          [record.id, name, JSON.stringify(record.data)],
        );
        // A trashed page with this id may exist (ON CONFLICT DO NOTHING returned
        // nothing) — fall through to a conflict copy rather than resurrect it.
        if (inserted.length > 0) return {action: 'created' as const, page: pageFromRow(inserted[0])};
      } else {
        // Identical content → nothing to do (our own mirror write-back, or an
        // unmodified re-sync). Compare the canonical JSON.
        if (decision === 'unchanged') {
          return {action: 'unchanged' as const, page: current};
        }
        // DB strictly newer than the file's base → conflict → DB wins.
        if (decision === 'update') {
          const page = await this.upsertPageTx(tx, record.id,
            {id:record.id,name:current.name,data:record.data,expectedRev:current.rev,replace:true},
            undefined,undefined,'boundary',nowIso,true);
          return {action:'updated' as const,page};
        }
      }

      // Conflict (or a colliding-id trashed page): import the disk version as a
      // suffixed copy so nothing is silently lost (DB-wins, no data loss).
      const dataJson = JSON.stringify(record.data);

      // Idempotency (OB-241): an external sync tool (Dropbox/iCloud/Syncthing) can
      // re-apply the *same* divergent file over and over — each carrying the same
      // stale base — and the conflict-restore keeps rewriting the canonical bytes
      // back over it, so the file diverges again on the very next re-apply. Minting
      // a fresh copy each time produced an unbounded "(conflicted copy)" storm
      // (10+ GB of duplicate pages/files). Before inserting, reuse an existing
      // conflict copy that already holds this exact content, so one external
      // divergence yields at most ONE copy and the re-import loop converges. The
      // safety guarantee is unchanged: the divergent content is still preserved.
      const existingCopy = await tx.query<PageRow>(
        `SELECT id, rev, content_epoch, name, data, database_id, parent_id, properties, created_at, updated_at,
           (SELECT id FROM databases WHERE page_id = pages.id) AS hosted_database_id
         FROM pages
         WHERE deleted_at IS NULL AND id <> $1 AND name LIKE '% (conflicted copy%' AND data = $2::jsonb
         ORDER BY created_at ASC
         LIMIT 1`,
        [record.id, dataJson],
      );
      if (existingCopy.length > 0) return {action: 'conflict' as const, page: pageFromRow(existingCopy[0])};

      // A genuinely distinct divergent edit → mint a fresh copy. Fresh id so it
      // never collides with the canonical row. Strip any existing
      // "(conflicted copy …)" suffix first (OB-241): a conflict-of-conflict re-adds
      // exactly one level instead of deep-chaining `(…)(…)(…)`. Reuse semantics
      // above are unaffected — they key on the stored name + data, not this derivation.
      const baseName = stripConflictSuffix((record.name ?? 'Untitled').trim()).trim() || 'Untitled';
      const taken = new Set<string>();
      const name = await freeName(tx, `${baseName} (conflicted copy ${nowIso})`, taken, 'conflicted copy');
      const copy = await tx.query<PageRow>(
        `INSERT INTO pages (id, name, data, position, updated_at)
         VALUES ($1, $2, $3::jsonb,
           (SELECT COALESCE(MAX(position), -1) + 1 FROM pages WHERE parent_id IS NULL), now())
         RETURNING id, rev, content_epoch, name, data, database_id, parent_id, properties, created_at, updated_at,
           (SELECT id FROM databases WHERE page_id = pages.id) AS hosted_database_id`,
        [randomUUID(), name, dataJson],
      );
      // Count it only after the row lands (ER-2): the counter advances solely for
      // genuinely new content, so the convergence invariant — one external
      // divergence ⇒ at most one conflict copy per (page-id, content) — holds, and
      // the mirror's per-page-id cap (ER-4) can spot a storm regression without
      // being fooled by repeated re-applies of the same content.
      this.sharedState.conflictCopiesMinted += 1;
      return {action: 'conflict' as const, page: pageFromRow(copy[0])};
    });
  }

  /** Fetch a single (live, non-trashed) page by id, or `null`. */
  async getPage(id: string): Promise<StoredPage | null> {
    const rows = await this.db.query<PageRow>(
      `SELECT ${PAGE_COLUMNS} FROM ${PAGE_FROM} WHERE p.id = $1 AND p.deleted_at IS NULL`,
      [id],
    );
    return rows.length > 0 ? pageFromRow(rows[0]) : null;
  }

  /**
   * Fetch a (live, non-trashed) page by name. Names are not unique (migration
   * 0015); when several live pages share one, the most recently updated wins,
   * so the lookup stays deterministic.
   */
  async getPageByName(name: string): Promise<StoredPage | null> {
    const rows = await this.db.query<PageRow>(
      `SELECT ${PAGE_COLUMNS} FROM ${PAGE_FROM} WHERE p.name = $1 AND p.deleted_at IS NULL
       ORDER BY p.updated_at DESC, p.id LIMIT 1`,
      [name],
    );
    return rows.length > 0 ? pageFromRow(rows[0]) : null;
  }

  /**
   * Create or update a page. Mints a UUID when `input.id` is absent. `parent_id`
   * is written only on insert (a `parentId` in the payload nests a *new* page);
   * `database_id` and manual `properties` are owned by the database row APIs.
   * On update only `name`/`data` change, so a routine content save never
   * clobbers a page's parent, database membership, or properties.
   *
   * ER-7: a keyless create (no `id`) mints a fresh UUID each call, so a retried/
   * replayed create POST would otherwise duplicate the page (the client-side OB-241
   * analogue). When the caller carries an `idempotencyKey`, the create is deduped
   * PER-PRINCIPAL — a replay with the same (principal, key) returns the page the
   * first call minted. The key is *claimed* before the page is written (an `INSERT
   * … ON CONFLICT DO NOTHING` on the per-principal PK) so even on a non-serialized
   * backend two racing replays can't both create a page. Scoping the claim to the
   * resolved principal subject means one principal's key can never collide with or
   * overwrite another's write.
   *
   * The per-principal guarantee rests on subject UNIQUENESS — verified jws users
   * (`iss#sub`) and the local owner (`local:owner`). When there is no resolved
   * principal subject we skip the claim entirely and fall through to a normal
   * (non-idempotent) create, rather than key on a shared sentinel that would let
   * unrelated keyless callers collide. (Anonymous guests share one subject and are
   * the write-excluded class under a locked instance, so they're not relied on here.)
   */
  async upsertPage(input: PageInput, author?: Principal, opts?: UpsertPageOptions): Promise<StoredPage> {
    // LGR-3: an upsert ONTO a ledger page (host or row) is a direct ledger write —
    // rejected at the store layer so local mode is enforced identically. A keyless
    // create is unaffected (a fresh id can't be a ledger page).
    if (input.id) await this.assertNotLedgerPage(input.id);
    const captureMode = opts?.restore ? 'force' : opts?.captureMode ?? 'coalesced';
    const clientKey = input.idempotencyKey?.trim();
    const subject = author?.subject;
    if (!input.id && clientKey && subject) {
      return this.pageWriteTx(async (tx) => {
        const result = await claimKeyedCreate(tx, subject, clientKey, (id) =>
          this.upsertPageTx(tx, id, input, author, undefined, captureMode, undefined, opts?.restore),
        );
        return result.page;
      });
    }
    const id = input.id ?? randomUUID();
    return this.pageWriteTx((tx) => this.upsertPageTx(tx, id, input, author, undefined, captureMode, undefined, opts?.restore));
  }

  /**
   * The page upsert body, run on a caller-supplied transaction so the ER-7 key
   * claim and the page write commit atomically.
   *
   * `authorsByBlock` overrides the single-principal attribution for the
   * server-authoritative persist path (Collab T9): when the SERVER writes one
   * converged snapshot merging edits from several writers, each changed block is
   * attributed to the verified subject of the principal whose update actually
   * changed it (see {@link saveServerDoc}), rather than crediting every changed
   * block to one `author`. Absent ⇒ the normal single-`author` stamp.
   */
  private async upsertPageTx(
    tx: Db,
    id: string,
    input: PageInput,
    author?: Principal,
    authorsByBlock?: ReadonlyMap<string, string>,
    captureMode: CaptureMode = 'coalesced',
    stampTime?: string,
    patchReplacement = false,
  ): Promise<StoredPage> {
    // Stamp per-block mtimes relative to the page's prior content so an
    // unchanged block keeps its timestamp and a changed one is restamped — the
    // change signal the disk mirror, watcher, and conflict resolver read. The
    // read + write run in one transaction (serialized by the PGlite mutex) so a
    // concurrent save can't race the stamp. The same prior read also stamps
    // per-block verified authorship (OB-170), so attribution travels with the
    // snapshot through any later sync.
    const immutableRestore = captureMode === 'force' && input.replace !== true;
    await this.assertRowHostLiveTx(tx, id);
    // Every content writer participates in the same epoch/history decision,
    // including legacy EditorJS pages before their first binary checkpoint.
    let prior = await tx.query<PageRow>('SELECT * FROM pages WHERE id = $1 FOR NO KEY UPDATE', [id]);
    if (prior.length === 0) {
      // FOR NO KEY UPDATE cannot lock an absent row. Serialize competing first saves.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [id]);
      prior = await tx.query<PageRow>('SELECT * FROM pages WHERE id = $1 FOR NO KEY UPDATE', [id]);
    }
    if (prior[0]?.deleted_at != null) throw new PageTrashedError();
    const priorPage = prior.length ? pageFromRow(prior[0]) : null;
    if (input.expectedRev !== undefined && (!Number.isSafeInteger(input.expectedRev) || input.expectedRev <= 0)) {
      throw new HTTPException(400, {message: 'expectedRev must be a positive safe integer'});
    }
    if (priorPage && input.replace && input.expectedRev === undefined) throw new PageRevisionConflictError(priorPage, 'revision-required');
    const binary = (input.data?.blockdoc as {update?: string} | undefined)?.update;
    if (priorPage && captureMode !== 'force' && input.expectedRev === undefined && (!binary || input.revisionAware !== true)) {
      const strict = this.requireJsonRevision || (await new PageStore(tx).getInstanceConfig()).requireJsonRevision;
      if (strict) throw new PageRevisionConflictError(priorPage, 'revision-required');
    }
    if (priorPage && input.expectedRev !== undefined && (input.expectedRev < Number(prior[0].content_epoch ?? 1) || (input.expectedRev !== priorPage.rev && (!binary || input.replace)))) {
      throw new PageRevisionConflictError(priorPage);
    }
    if (priorPage?.data.blockdoc && !input.data?.blockdoc) {
      // Retain the exact replaced binary even within the ordinary 45s coalesce
      // window, and publish a new content epoch so live editors adopt or conflict.
      captureMode = 'force';
    }
    if (prior.length === 0) {
      if (input.copyOf || (input.ownAccess && input.parentId)) {
        await lockAccessTree(tx);
        await this.requireStillCreateTx(tx, author);
      }
      if (input.parentId) await this.assertPageThereTx(tx, input.parentId);
    }
    const start = prior.length === 0
      ? await this.startAccessTx(tx, {id, up: input.parentId ?? null, row: false}, input.copyOf, !!input.ownAccess)
      : {visibility: 'inherit' as const, ownAccess: false, listed: true};
    let priorData = prior.length > 0 ? parseSnapshot(prior[0].data) : null;
    if (priorData && refreshProjection(priorData) !== priorData) {
      // Only the format-migration case takes this lock. Recheck after locking so
      // a concurrent genuine save cannot be overwritten by a stale refresh.
      const locked = await tx.query<PageRow>('SELECT data FROM pages WHERE id = $1 FOR NO KEY UPDATE', [id]);
      priorData = locked.length ? parseSnapshot(locked[0].data) : null;
      if (priorData) {
        const refreshed = refreshProjection(priorData);
        if (refreshed !== priorData) {
          // Content order is corrected, but this is not a user revision: retain
          // updated_at, mtimes and verified authors, and capture no history.
          await tx.query('UPDATE pages SET data = $2::jsonb WHERE id = $1 AND deleted_at IS NULL', [id, JSON.stringify(refreshed)]);
          priorData = refreshed;
        }
      }
    }
    let incoming = patchReplacement
      ? await canonicalImportContent(id, priorPage?.contentEpoch, input.data ?? EMPTY_SNAPSHOT)
      : refreshProjection(input.data ?? EMPTY_SNAPSHOT);
    if (priorPage) incoming = await normalizePageJsonIds(id, priorPage.contentEpoch, incoming);
    let healedBinary = false;
    const healPrior = async (): Promise<void> => {
      const blockdoc = priorData?.blockdoc as {update?:string} | undefined;
      if (!priorPage || !blockdoc?.update) return;
      priorData = await materializePageSeed(id, {...priorData!, blockdoc:{...blockdoc, update:undefined}}, priorPage.contentEpoch, true);
      priorPage.data = priorData;
      healedBinary = true;
      captureMode = 'boundary';
    };
    // Explicit repairs are rare; ordinary saves detect corruption in the
    // existing merge decode, avoiding an additional hot-path decode.
    if (input.replace && priorData?.blockdoc) {
      const update = (priorData.blockdoc as {update?:string}).update;
      if (update) try { Y.decodeUpdate(Uint8Array.from(atob(update), c=>c.charCodeAt(0))); }
      catch { await healPrior(); }
    }
    const merge = async (replacement=false): Promise<PageSnapshot> => {
      try { return mergePageContent(priorPage!, incoming, replacement, mergeEvidence); }
      catch (error) {
        if (!(error instanceof PageRevisionConflictError) || error.reason !== 'invalid-binary' || healedBinary) throw error;
        // Only heal an unreadable stored update; an invalid submitted body is
        // still refused without mutating the page or its revision.
        const update = (priorData?.blockdoc as {update?:string} | undefined)?.update;
        if (!update) throw error;
        try { Y.decodeUpdate(Uint8Array.from(atob(update), c=>c.charCodeAt(0))); }
        catch { await healPrior(); return mergePageContent(priorPage!, incoming, false, mergeEvidence); }
        throw error;
      }
    };
    const legacyBinary = !!priorPage && !!binary && input.expectedRev === undefined && input.revisionAware !== true && captureMode !== 'force' && input.replace !== true;
    const mergeEvidence:MergeEvidence={unfenced: input.expectedRev === undefined};
    let legacyForeign = false;
    let legacyMerged: PageSnapshot | undefined;
    if (legacyBinary && priorPage) {
      // Capability says how a conflict can be handled, never whether histories
      // are compatible. Ordinary old/new peers share the same union path.
      priorPage.data = await materializePageSeed(id, priorPage.data, priorPage.contentEpoch);
      if ((priorPage.data.blockdoc as {update?:string} | undefined)?.update) {
        try { legacyMerged = await merge(); }
        catch (error) {
          if (!(error instanceof PageRevisionConflictError) || error.reason !== 'foreign-history') throw error;
          legacyForeign = true;
        }
      } else legacyForeign = true;
      if (legacyForeign) {
        const validate = new Y.Doc();
        try { Y.applyUpdate(validate, Uint8Array.from(atob(binary!), ch => ch.charCodeAt(0))); }
        catch { throw new HTTPException(400, {message: 'Invalid binary page update'}); }
        finally { validate.destroy(); }
      }
    }
    // EditorJS has no shared binary base to patch. A changed legacy snapshot is
    // a visible replacement even before the page has ever held a binary doc.
    const legacyJson = !!priorData && !incoming.blockdoc;
    let compatibleRepair = false;
    if (healedBinary && input.replace && priorPage) {
      try { mergePageContent(priorPage, incoming); compatibleRepair = true; }
      catch (error) { if (!(error instanceof PageRevisionConflictError) || error.reason !== 'foreign-history') throw error; }
    }
    const replacementRequested = captureMode === 'force' || input.replace === true && !compatibleRepair || legacyForeign || legacyJson;
    // A restore of identical projected content must retain the live CRDT base.
    // Audit metadata and encoding history do not constitute a content change.
    let sameContent = replacementRequested && priorData && samePageContent(priorData, incoming);
    if (sameContent && input.replace && priorData?.blockdoc) {
      const priorUpdate = (priorData.blockdoc as {update?: string}).update;
      // A corrupt encoding is not an identical-content no-op: this explicit
      // repair must establish a readable durable binary even without typing.
      if (priorUpdate) try { Y.decodeUpdate(Uint8Array.from(atob(priorUpdate), c => c.charCodeAt(0))); }
      catch { sameContent = false; }
    }
    const patched = patchReplacement && priorPage && priorData && !sameContent
      ? patchPageContent({...priorPage, data: priorData}, incoming) : null;
    const replacement = replacementRequested && !sameContent && !patched;
    if ((legacyForeign || (legacyJson && !!priorData?.blockdoc)) && replacement) captureMode = 'force';
    if (priorPage && priorData && !replacement) priorPage.data = await materializePageSeed(id, priorData, priorPage.contentEpoch);
    let content = sameContent ? priorData! : patched ?? legacyMerged ?? (legacyForeign ? incoming : priorPage
      ? await merge(replacement)
      : await materializePageSeed(id, incoming, 1));
    // A JSON write after healing an absent block list must also leave readable binary.
    if (healedBinary) content = await materializePageSeed(id, content, priorPage?.contentEpoch);
    if (!priorPage && binary) {
      try { content = mergePageContent({id, data: EMPTY_SNAPSHOT} as StoredPage, content); }
      catch { throw new HTTPException(400, {message: 'Invalid binary page update'}); }
    }
    const refused = author?.verifiedVia === 'pat' && priorData ? webSourceSaveRefusal(priorData, content) : null;
    if (refused) throw new HTTPException(403, {message: refused});
    // A marker alone is not an epoch fence. Cover old bundles and marker-only
    // callers alike when erased overlap cannot establish a retained identity.
    // Retained-prefix matches coalesce ordinarily; only entirely erased
    // overlap can request this ambiguous-removal boundary.
    const erasedOnlyAdditions = input.expectedRev === undefined && (mergeEvidence.erasedOnlyAdditions === true || mergeEvidence.erasedOnlyDeletes === true);
    if (erasedOnlyAdditions) captureMode = 'force';
    let retiredLineage=false;
    if(!replacement && priorPage && (priorPage.contentEpoch??1)>1 && mergeEvidence.introducedClients?.length) {
      const boundaries=await tx.query<{data:PageSnapshot|string}>(
        'SELECT data FROM page_versions WHERE page_id=$1 AND (protected_until IS NOT NULL OR capture_class=3) ORDER BY created_at DESC',[id]);
      retiredLineage=boundaries.some(version=>containsHistoryClient(parseSnapshot(version.data),mergeEvidence.introducedClients!));
      if(retiredLineage)captureMode='force';
    }
    const stamped = stampSnapshotMtimes(priorData, content, stampTime ?? new Date().toISOString());
    const data = authorsByBlock
      ? stampSnapshotAuthorsPerBlock(priorData, stamped, authorsByBlock)
      : stampSnapshotAuthors(priorData, stamped, authoredSubject(author));
    // PVH-1: snapshot the state being REPLACED (the prior `data`) into
    // `page_versions` — a row = "what the page was before this save", the state you
    // can roll back TO. Runs BEFORE the upsert, in the same transaction, reading the
    // still-current `pages.data`. The guards mirror the no-op skip below:
    //   • `p.data IS DISTINCT FROM $2::jsonb` — the SAME normalized-jsonb change
    //     signal, so a no-op save (or a name-only change) writes NO version. ALWAYS
    //     applied, in both capture modes.
    //   • the coalesce `NOT EXISTS` — skip when a version was captured within the
    //     last PAGE_VERSION_COALESCE_SECONDS, so a burst of saves collapses to one.
    //     Applied only in `'coalesced'` mode (the default, every routine save).
    // Replacement/restore/ambiguous boundaries may add one protected capture
    // beyond ordinary coalescing, but never more than two per page/window.
    // The first is immutable; the second rolls to the latest preimage, not
    // every intermediate state. Identical JSON still captures nothing.
    // A brand-new page matches no `p.id` row, so a create captures nothing (it
    // replaces no prior state). Author is the verified saving principal (who
    // superseded the captured state); a server-merged checkpoint has no single save
    // principal, so its columns are null (per-block authorship lives in the snapshot).
    const captureParams: unknown[] = [
      randomUUID(),
      JSON.stringify(data),
      id,
      author?.subject ?? null,
      author?.issuer ?? null,
      author?.name ?? null,
      author?.verifiedVia ?? null,
    ];
    const boundaryRequested = healedBinary || erasedOnlyAdditions || retiredLineage
      || ((replacement || patchReplacement) && (captureMode === 'force' || captureMode === 'boundary' || input.replace === true));
    const destructive = !immutableRestore && boundaryRequested && !!priorData && destroysPageContent(priorData,content);
    const protectedBoundary = !immutableRestore && boundaryRequested && (healedBinary || destructive);
    const captureClass = immutableRestore ? 3 : protectedBoundary
      ? (!healedBinary && !patchReplacement && (input.replace === true || replacement && input.expectedRev !== undefined) ? 2 : 1) : 0;
    if (immutableRestore) captureMode='force';
    else captureMode=protectedBoundary?'boundary':'coalesced';
    // Older text that nobody was shown: this version is about to be the only place that has it.
    const keepsOlderText = !!priorData && losesOlderText(priorData, content) === true && !(await tx.query(
      'SELECT 1 FROM page_versions WHERE page_id=$1 AND protected_until=\'infinity\' LIMIT 1', [id])).length;
    if (keepsOlderText) captureMode='force';
    if(protectedBoundary){
      // Preserve the immutable first slot. A lower-class automatic capture may
      // not replace the deliberate latest slot. A new id makes previews stable.
      await tx.query(`DELETE FROM page_versions WHERE id=(
        SELECT id FROM page_versions WHERE page_id=$1 AND capture_class IN (1,2)
          AND created_at>now()-($2::int*interval '1 second')
        ORDER BY created_at,id OFFSET 1 LIMIT 1) AND capture_class <= $3`,
      [id,PAGE_VERSION_COALESCE_SECONDS,captureClass]);
    }
    const coalesceClause = captureMode==='force' ? '' : captureMode==='boundary'
      ? `AND (SELECT count(*) FROM page_versions v WHERE v.page_id=p.id AND v.capture_class IN (1,2)
          AND v.created_at>now()-($8::int*interval '1 second')) < 2`
      : `AND NOT EXISTS (SELECT 1 FROM page_versions v WHERE v.page_id=p.id
          AND v.created_at>now()-($8::int*interval '1 second'))`;
    if(captureMode!=='force')captureParams.push(PAGE_VERSION_COALESCE_SECONDS);
    await tx.query(`INSERT INTO page_versions
      (id,page_id,data,author_subject,author_issuer,author_name,author_verified,protected_until,created_at,capture_class)
      SELECT $1,p.id,p.data,$4,$5,$6,$7,
        ${keepsOlderText?'\'infinity\'':protectedBoundary?`now()+interval '${PAGE_VERSION_COALESCE_SECONDS} seconds'`:'NULL'},
        ${protectedBoundary?'GREATEST(now(),(SELECT max(created_at)+interval \'1 microsecond\' FROM page_versions WHERE page_id=p.id))':'now()'},
        ${keepsOlderText && captureClass<3 ? 0 : captureClass}
      FROM pages p WHERE p.id=$3 AND p.data IS DISTINCT FROM $2::jsonb ${coalesceClause}`,captureParams);
    const rows = await tx.query<PageRow>(
      // A new page is appended to the bottom of its sibling group (one past the
      // current max position). Like `parent_id`, `position` is set only on
      // insert — a routine content save (ON CONFLICT) never reorders the page.
      //
      // The `WHERE` on DO UPDATE skips a no-op save: when the (re-stamped) name
      // and data are unchanged, re-saving would only leak a dead MVCC tuple —
      // pure bloat on PGlite, which has no autovacuum (OB-164). `IS DISTINCT
      // FROM` compares the *normalized* jsonb value, so a different key order or
      // whitespace alone doesn't count as a change. A skipped update also leaves
      // `updated_at` untouched, so the mirror/watcher don't see a phantom edit.
      `INSERT INTO pages (id, name, data, parent_id, position, listed, own_access, visibility, updated_at)
       VALUES ($1, $2, $3::jsonb, $4,
         (SELECT COALESCE(MAX(position), -1) + 1 FROM pages WHERE parent_id IS NOT DISTINCT FROM $4),
         COALESCE($5, true), $7, $8, now())
       ON CONFLICT (id) DO UPDATE
         SET name = EXCLUDED.name,
             data = EXCLUDED.data,
             content_epoch = CASE WHEN $6 THEN -1 ELSE pages.content_epoch END,
             updated_at = now()
         WHERE pages.deleted_at IS NULL
           AND (pages.data IS DISTINCT FROM EXCLUDED.data
            OR pages.name IS DISTINCT FROM EXCLUDED.name)
       RETURNING id, rev, content_epoch, name, data, database_id, parent_id, properties, created_at, updated_at,
         (SELECT id FROM databases WHERE page_id = pages.id) AS hosted_database_id`,
      [id, input.name ?? null, JSON.stringify(data), input.parentId ?? null, start.listed ? input.listed ?? null : false, replacement, start.ownAccess, start.visibility],
    );
    // ON CONFLICT locks/rechecks the current row, including after a concurrent
    // trash commits. Refusal rolls back the speculative version capture above.
    // Otherwise an empty result is a no-op save; return the current row.
    if (rows.length === 0) {
      const existing = await tx.query<PageRow>(
        `SELECT ${PAGE_COLUMNS} FROM ${PAGE_FROM} WHERE p.id = $1`,
        [id],
      );
      if (existing[0].deleted_at != null) throw new PageTrashedError();
      return pageFromRow(existing[0]);
    }
    if (prior.length === 0 && input.copyOf) await this.keepWithMakerTx(tx, id, author);
    return pageFromRow(rows[0]);
  }

  /**
   * Durably checkpoint the block document of an EXISTING page from the server's
   * canonical Yjs doc (Collab T9 — server-authoritative persistence). Unlike
   * {@link upsertPage} this never creates a page and never touches its name: it
   * replaces only the block document (`editor: 'blocks'` + `blockdoc`) on the page's
   * prior snapshot, then runs the SAME transactional stamp + no-op-skip write as
   * every other content save — so OB-241's per-block mtimes, the disk mirror, the
   * conflict-copy machinery, and the idempotent-write skip all apply unchanged.
   *
   * Attribution is per-block (`authorsByBlock`: `blockId → verified subject`) so the
   * merged checkpoint credits each changed block to the principal whose ingested
   * update actually changed it (OB-170), never "the server". Returns the updated
   * page, or `null` when the page no longer exists (deleted mid-session) — a server
   * checkpoint must never resurrect a deleted page.
   */
  async saveServerDoc(
    id: string,
    blockdoc: unknown,
    authorsByBlock: ReadonlyMap<string, string>,
    expectedRev?: number,
  ): Promise<StoredPage | null> {
    await this.assertNotLedgerPage(id); // LGR-3: no collab-persist path into ledger rows
    return this.pageWriteTx(async (tx) => {
      const prior = await tx.query<{name: string | null; data: PageSnapshot | string | null}>(
        'SELECT name, data FROM pages WHERE id = $1 AND deleted_at IS NULL',
        [id],
      );
      if (prior.length === 0) return null; // deleted mid-session — do not resurrect
      const priorData = parseSnapshot(prior[0].data);
      // Replace only the block document; keep every other snapshot facet (legacy
      // editorjs/values/names, etc.). upsertPageTx re-reads prior + stamps mtimes.
      const data = {...priorData, editor: 'blocks', blockdoc};
      return this.upsertPageTx(tx, id, {id, name: prior[0].name, data, revisionAware: true, expectedRev}, undefined, authorsByBlock);
    });
  }

  /** Atomically merge a stored-page delta, preserving current metadata and deletion. */
  async applyPageUpdate(id: string, update: Uint8Array, author: Principal): Promise<StoredPage | 'stale' | null> {
    await this.assertNotLedgerPage(id);
    return this.pageWriteTx(async (tx) => {
      await this.assertRowHostLiveTx(tx, id);
      const prior = await tx.query<{name: string | null; data: PageSnapshot | string | null}>(
        'SELECT name, data FROM pages WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id],
      );
      if (!prior.length) return null;
      let data = parseSnapshot(prior[0].data);
      let base = (data.blockdoc as {update?: string} | undefined)?.update;
      if (!base) return 'stale' as const;
      const doc = new Y.Doc();
      try {
        try { Y.decodeUpdate(Buffer.from(base,'base64')); } catch {
          data=await materializePageSeed(id,{...data,blockdoc:{...data.blockdoc as object,update:undefined}},
            Number((await tx.query<{content_epoch:number|string}>('SELECT content_epoch FROM pages WHERE id=$1',[id]))[0].content_epoch), true);
          base=(data.blockdoc as {update:string}).update;
        }
        // Missing JSON blocks heals to an empty base, as on ordinary writes.
        if (base && bringsOtherConversion(Buffer.from(base,'base64'), update)) return 'stale' as const;
        if (base) Y.applyUpdate(doc,Buffer.from(base,'base64'));
        Y.applyUpdate(doc, update);
        if (doc.store.pendingStructs || doc.store.pendingDs) return 'stale' as const;
        return await this.upsertPageTx(tx, id, {
          id, name: prior[0].name, revisionAware: true, data: {...data, editor: 'blocks', blockdoc: encodeServerBlockDoc(doc)},
        }, author);
      } finally { doc.destroy(); }
    });
  }

  /**
   * Move a page within the sidebar tree: re-parent it to `parentId` (`null` =
   * top level) and renumber `orderedIds` — the full ordered list of sibling ids
   * under that parent, including this page — to sequential positions. Rejects a
   * move that would create a cycle (the new parent is the page itself or one of
   * its descendants) by returning `null`; also returns `null` when the page is
   * missing. Runs in one transaction so the tree never observes a half-move.
   *
   * A move opens the page, and those under it, to nobody new: whatever would is kept out
   * of the new place's sharing. `confirm`, from {@link moveAccess}, lets exactly the people
   * in that the person was shown. What the page had from its old place ends either way.
   */
  async movePage(
    id: string,
    parentId: string | null,
    orderedIds: string[],
    author?: Principal,
    confirm?: string,
  ): Promise<StoredPage | null> {
    if (author?.verifiedVia === 'pat') {
      // The body is caller-supplied JSON. Refuse anything but ids before any SQL:
      // a non-array bound to the plan's array parameter is a protocol error.
      if ((parentId !== null && (typeof parentId !== 'string' || !UUID_SHAPE.test(parentId))) || !isStringArray(orderedIds)) {
        throw new HTTPException(400, {message: 'orderedIds must be an array of page ids, and parentId a page id or null'});
      }
      // A string that is not UUID-shaped (a NUL character included) names no page.
      // It gets the answer of any id the token cannot read, and never reaches SQL.
      if (orderedIds.some(key => !UUID_SHAPE.test(key))) throw new HTTPException(403, {message: AGENT_ORDER_UNREADABLE});
      // Lock only what the decision reads and the write touches: the moved page,
      // the destination parent, siblings whose position is rewritten, and siblings
      // whose listing place relative to another can change (their mode decides).
      // Stationary siblings that nothing passes stay unlocked, so a human save of
      // another root page is not blocked. No weaker row lock would help for them:
      // every UPDATE of a row takes NO KEY UPDATE, which already conflicts with
      // FOR SHARE, and KEY SHARE excludes none of position, mode or trash changes.
      // A concurrent human change to an unlocked sibling is a blind write to a row
      // this move does not write, so the outcome equals this move followed by
      // that change. Token moves decide from
      // what they read, so two of them in one parent must not interleave: the
      // parent row lock does that below a page, the advisory lock at the root.
      // Human root moves do not take that advisory lock and need not: a human
      // move is not subject to the suggest rule and decides nothing from sibling
      // order, so it is the blind write described above; where it writes a row
      // this move also writes or passes, the row locks order the two.
      // The plan kept from the last `select` call is read after the row locks.
      let plan: AgentMovePlanRow[] = [];
      let turn = false;
      return this.withAgentEditLocks(async (tx) => {
        plan = await tx.query<AgentMovePlanRow>(AGENT_MOVE_PLAN, [id, parentId, orderedIds]);
        const pages = [id, ...plan.filter(row => row.written || row.crosses).map(row => row.id)];
        if (parentId) pages.push(parentId);
        return {pages, databases: [], policy: [id, ...plan.filter(row => row.crosses).map(row => row.id)]};
      }, async (store, policy) => {
        // Readability is decided before membership, with one status and message,
        // so a refusal never tells the token whether an id it cannot read is a
        // live child of the destination. A sibling the token cannot read may be
        // neither named, rewritten nor passed.
        const readable = await store.agentOrderReader(author);
        const unreadable = new HTTPException(403, {message: AGENT_ORDER_UNREADABLE});
        if (parentId && !await readable(parentId)) throw unreadable;
        for (const key of orderedIds) {
          if (key !== id && !await readable(key)) throw unreadable;
        }
        const live = new Set([id, ...plan.map(row => row.id)]);
        if (new Set(orderedIds).size !== orderedIds.length || orderedIds.some(key => !live.has(key))) {
          throw new HTTPException(400, {
            message: 'Page order must contain unique live siblings; list pages again and retry',
          });
        }
        for (const row of plan) {
          if ((row.written || row.crosses) && !await readable(row.id)) throw unreadable;
        }
        await store.requireAgentEditSet(store.db, policy);
        if (!turn && await store.getsOtherParentTx(store.db, id, parentId)) throw new MovedMeanwhileError();
        // The human path owns the ledger, existence and cycle rules and the parent
        // write. Positions are then written only where the locked plan says they
        // change (the same no-op skip as the human path).
        if (!await store.movePage(id, parentId, [])) return null;
        const positions = plan.filter(row => row.written).map(row => [row.id, Number(row.next_position)] as const);
        if (orderedIds.includes(id)) positions.push([id, orderedIds.indexOf(id)]);
        for (const [key, position] of positions) {
          await store.db.query(
            `UPDATE pages SET position = $2
               WHERE id = $1 AND position IS DISTINCT FROM $2
                 AND parent_id IS NOT DISTINCT FROM $3 AND database_id IS NULL`,
            [key, position, parentId],
          );
        }
        return store.getPage(id);
      }, parentId === null, async (tx) => {
        turn = await this.lockMoveAccessTx(tx, id, parentId);
        await this.requireStillWriteTx(tx, id, author);
      });
    }
    [id, parentId] = [plainId(id), parentId && plainId(parentId)];
    // LGR-3: a ledger page is never the MOVED page, and a ledger page is never
    // the DESTINATION parent — splicing a foreign page into the ledger subtree
    // is exactly what `stripManagedLedger` refuses on the import path, so the
    // two doors must agree. (Neither assert alone is enough: `orderedIds` is a
    // third write channel, constrained separately below. And none of this is
    // what keeps a foreign cascade off the ledger — that is the import-bundle
    // skip-set, which refuses to re-home a ledger host page.)
    await this.assertNotLedgerPage(id);
    if (parentId) await this.assertNotLedgerPage(parentId);
    let access: MoveAccess | null = null;
    const ok = await this.pageWriteTx(async (tx) => {
      const turn = await this.lockMoveAccessTx(tx, id, parentId);
      await this.assertRowHostLiveTx(tx, id);
      if (parentId) await this.assertPageLiveTx(tx, parentId);
      const exists = await tx.query<{id: string}>('SELECT id FROM pages WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id]);
      if (exists.length === 0) return false;
      if (parentId) await this.lockStableMoveDestinationTx(tx, parentId);

      if (parentId !== null) {
        // The new parent must not be the page itself or any of its descendants,
        // or the tree would form a cycle.
        const cycle = await tx.query<{id: string}>(
          `WITH RECURSIVE subtree AS (
             SELECT id FROM pages WHERE id = $1
             UNION
             SELECT p.id FROM subtree s ${dependentChildren('s')}
           )
           SELECT id FROM subtree WHERE id = $2`,
          [id, parentId],
        );
        if (cycle.length > 0) return false;
      }

      access = await this.planMoveAccessTx(tx, id, parentId, turn, author, confirm);
      const moved = await tx.query('UPDATE pages SET parent_id = $2, updated_at = now() WHERE id = $1 AND deleted_at IS NULL RETURNING id', [id, parentId]);
      if (moved.length === 0) return false;
      if (access) await this.settleMoveTx(tx, id, access);
      for (let i = 0; i < orderedIds.length; i += 1) {
        // No-op-skip (ER-9): only write rows whose position actually changes — the
        // same `IS DISTINCT FROM` guard `upsertPage` uses — so a renumber that leaves
        // most siblings put doesn't churn a dead MVCC tuple per row (PGlite has no
        // autovacuum, OB-164).
        //
        // SECURITY (LGR-3 F1/F2): `orderedIds` is caller-supplied and was
        // previously unconstrained — ANY page id in the list got its `position`
        // rewritten, including DATABASE ROWS that are not siblings of anything
        // being moved. That was a second, unaudited write channel into ledger
        // rows: reordering a POSTED transaction's postings changes the order
        // `postingsForTx` returns, hence the canonical `transactionContent`
        // serialization the audit hashes are taken over. The renumber is now
        // constrained to what it always meant — real page-tree siblings under
        // the move's target parent (`database_id IS NULL` excludes every
        // database row, ledger rows included). A non-sibling id in the list is
        // simply ignored, exactly as an unknown id already was.
        await tx.query(
          `UPDATE pages SET position = $2
             WHERE id = $1 AND position IS DISTINCT FROM $2
               AND parent_id IS NOT DISTINCT FROM $3 AND database_id IS NULL AND deleted_at IS NULL`,
          [orderedIds[i], i, parentId],
        );
      }
      return true;
    });
    if (ok && access) this.bumpAccess(); // a page's place can decide who reads it, and those under it
    return ok ? this.getPage(id) : null;
  }

  private async getsOtherParentTx(tx: Db, id: string, parentId: string | null): Promise<boolean> {
    const [now] = await tx.query<{parent_id: string | null}>('SELECT parent_id FROM pages WHERE id = $1', [id]);
    return !!now && now.parent_id !== (parentId && plainId(parentId));
  }

  /** Moves that can change who reads a page take turns: those that give it another parent.
   *  True when this is one, and it is its turn. */
  private async lockMoveAccessTx(tx: Db, id: string, parentId: string | null): Promise<boolean> {
    if (!await this.getsOtherParentTx(tx, id, parentId)) return false;
    await lockAccessTree(tx);
    return true;
  }

  /** What the move does to who can read, or null when it can't change that. */
  private async planMoveAccessTx(tx: Db, id: string, parentId: string | null, turn: boolean, author?: Principal, confirm?: string): Promise<MoveAccess | null> {
    if (!await this.getsOtherParentTx(tx, id, parentId)) return null; // read again: the page is locked now
    if (!turn) throw new MovedMeanwhileError();
    await this.requireStillWriteTx(tx, id, author);
    const library = await this.libraryVisibility(tx);
    // Most moves are between places that share nothing with the pages under them.
    const nodes = await readAccessNodes(tx, parentId ? [id, parentId] : [id]);
    const page = nodes.get(id);
    const access = foldAccess(nodes, library);
    if (page && !page.ownAccess && ![page.up, page.row ? null : parentId].some((up) => up && handsOn(access(up)))) return null;
    const plan = await planMove(tx, id, parentId, library);
    const shared = plan.opened.length > 0 && confirm !== undefined;
    if (shared) await this.assertMoveConfirmedTx(tx, plan, parentId, author, confirm);
    return {plan, shared, library};
  }

  /** The person sharing by a move was shown these people, and may let them in. */
  private async assertMoveConfirmedTx(tx: Db, plan: MovePlan, parentId: string | null, author: Principal | undefined, confirm: string): Promise<void> {
    if (await textHash(moveSignature(plan)) !== confirm) {
      throw new HTTPException(409, {message: 'who can open the new place has changed; look again before moving'});
    }
    if (!author) return;
    const can = await this.accessCheck(tx, author, plan);
    if ((parentId && !can(parentId).canRead) || !plan.opened.every((page) => can(page.id).canWrite)) {
      throw new HTTPException(403, {message: 'only someone who can change all of these pages can share them'});
    }
  }

  private async settleMoveTx(tx: Db, id: string, {plan, shared, library}: MoveAccess): Promise<void> {
    const nodes = await readAccessNodes(tx, [...plan.access.keys()]);
    const page = nodes.get(id)!;
    const up = page.up ? foldAccess(nodes, library)(page.up) : null;
    // Where nothing comes from above, there is nothing to stay out of.
    if (page.ownAccess && (shared || !up?.passes.visibility && !up?.passes.grants.length)) {
      await applyPatches(tx, nodes, new Map([[id, {visibility: page.visibility, visibilityUnder: page.visibilityUnder, ownAccess: false}]]));
    }
    if (shared) await keepTrashClosed(tx, nodes, plan.access, library);
    else await applyPatches(tx, nodes, keepClosed(nodes, plan.access, library));
  }

  /** Who a move would let in, and whether it shuts anybody out. */
  async moveAccess(id: string, parentId: string | null, principal: Principal): Promise<PageMoveAccess> {
    [id, parentId] = [plainId(id), parentId && plainId(parentId)];
    return dependencyTransaction(this.db, async (tx) => {
      const [now] = await tx.query<{parent_id: string | null}>('SELECT parent_id FROM pages WHERE id = $1', [id]);
      if (!now || now.parent_id === parentId) return {opens: null, closes: false};
      const plan = await planMove(tx, id, parentId, await this.libraryVisibility(tx));
      if (!plan.opened.length) return {opens: null, closes: plan.closes};
      const can = await this.accessCheck(tx, principal, plan);
      const people = new Map<string, {name: string; from: string}>();
      for (const {people: added} of plan.opened) {
        for (const grant of added) people.set(grant.subject ?? grant.email!, {name: grant.email ?? grant.subject!, from: grant.on});
      }
      const scopes = plan.opened.flatMap(({scope}) => (scope && scope !== 'restricted' ? [scope] : []));
      return {
        opens: {
          pages: plan.opened.length,
          visibility: (['public', 'authenticated', 'members'] as const).find((scope) => scopes.includes(scope)) ?? null,
          people: people.size,
          names: [...people.values()].every(({from}) => can(from).canWrite) ? [...people.values()].map(({name}) => name) : null,
          allowed: plan.opened.every((page) => can(page.id).canWrite),
          confirm: await textHash(moveSignature(plan)),
        },
        closes: plan.closes,
      };
    });
  }

  /** Non-durable relay admission deliberately takes no transaction or row lock. */
  async assertPageWritable(pageId: string): Promise<void> {
    await this.checkPageAncestry(this.db, pageId, true, false);
  }

  /** A lock wait does not refresh a READ COMMITTED statement's recursive CTE.
   * Once the moving row is locked, repeat in fresh statements until the chain
   * contains exactly the already-locked set. All its outgoing parent/host edges
   * are then pinned against other moves' UPDATE locks through the cycle check
   * and commit. A changed chain grows the pinned set; a lock-order deadlock is
   * handled by the existing human/token transaction retry owner. */
  private async lockStableMoveDestinationTx(tx: Db, pageId: string): Promise<void> {
    let previous: string | undefined;
    for (;;) {
      const current = (await this.checkPageAncestry(tx, pageId, true, true)).join(',');
      if (current === previous) return;
      previous = current;
    }
  }

  /** Follow both containment edges, with UNION terminating malformed cycles. */
  private async checkPageAncestry(tx: Db, pageId: string, includeSelf: boolean, lock: boolean, ignoreTrashIds?: ReadonlySet<string>): Promise<string[]> {
    const rows = await tx.query<{id: string; deleted_at: unknown}>(
      `WITH RECURSIVE ancestors(id) AS (
         SELECT id FROM pages WHERE id = $1
         UNION
         SELECT edge.id FROM ancestors a JOIN pages p ON p.id = a.id
         LEFT JOIN databases d ON d.id = p.database_id
         CROSS JOIN LATERAL (VALUES (p.parent_id), (d.page_id)) edge(id)
         WHERE edge.id IS NOT NULL
       ) SELECT p.id, p.deleted_at FROM pages p JOIN ancestors a ON a.id = p.id
         WHERE ($2::boolean OR p.id <> $1) ORDER BY p.id ${lock ? 'FOR KEY SHARE OF p' : ''}`,
      [pageId, includeSelf],
    );
    if (rows.some(row => row.deleted_at != null && !ignoreTrashIds?.has(row.id))) throw new PageTrashedError(!rows.some(row => row.id === pageId && row.deleted_at != null));
    return rows.map(row => row.id);
  }

  private async assertRowHostLiveTx(tx: Db, pageId: string): Promise<void> {
    await this.checkPageAncestry(tx, pageId, false, true);
  }

  private async assertDatabaseHostLiveTx(tx: Db, databaseId: string): Promise<void> {
    const rows = await tx.query<{page_id: string}>('SELECT page_id FROM databases WHERE id = $1', [databaseId]);
    if (rows[0]) await this.assertPageLiveTx(tx, rows[0].page_id);
  }

  /** Shared liveness pins conflict with trash's UPDATE locks, not ordinary saves. */
  private async assertPageLiveTx(tx: Db, pageId: string): Promise<void> {
    await this.checkPageAncestry(tx, pageId, true, true);
  }

  /** The same for a page that something new is added to, which may be gone for good by now. */
  private async assertPageThereTx(tx: Db, pageId: string): Promise<void> {
    if (!(await this.checkPageAncestry(tx, pageId, true, true)).includes(plainId(pageId))) throw new HTTPException(404, {message: 'page not found'});
  }

  /** Retry a deadlock victim in a fresh transaction; never expose a database 500. What is
   *  read after waiting for a lock has to be what the other transaction left, whatever the
   *  server's default is: see {@link SEES_COMMITTED}. */
  private async pageWriteTx<T>(write: (tx: Db) => Promise<T>): Promise<T> {
    // The token gate owns its eight-attempt policy, including the final response.
    if (this.agentRetryOwned) return dependencyTransaction(this.db, write, SEES_COMMITTED);
    for (let attempt = 0; ; attempt++) {
      try { return await dependencyTransaction(this.db, write, SEES_COMMITTED); }
      catch (error) {
        if ((error as {code?: string}).code !== '40P01') throw error;
        if (attempt >= 2) throw new HTTPException(409, {message: 'page write conflicted; retry the operation'});
      }
    }
  }

  /** All pages whose availability depends on this root, including database rows. */
  async dependentPageIds(id: string): Promise<string[]> {
    return dependencyTransaction(this.db, async tx => (await tx.query<{id: string}>(
      `WITH RECURSIVE affected(id) AS (
         SELECT id FROM pages WHERE id = $1
         UNION
         SELECT p.id FROM affected a ${dependentChildren('a', 'p')}
       ) SELECT id FROM affected ORDER BY id`, [id],
    )).map(row => row.id));
  }

  async restoredDependents(id: string): Promise<StoredPage[]> {
    const ids = await this.dependentPageIds(id);
    return (await this.db.query<PageRow>(
      `SELECT ${PAGE_COLUMNS} FROM ${PAGE_FROM} WHERE p.id = ANY($1::uuid[]) AND p.deleted_at IS NULL`, [ids],
    )).map(pageFromRow);
  }

  /** Update only a page's name, leaving its data untouched. */
  async renamePage(id: string, name: string | null): Promise<StoredPage | null> {
    await this.assertNotLedgerPage(id); // LGR-3 (an account rename goes through the ledger API)
    return this.pageWriteTx(async (tx) => {
      await this.assertPageLiveTx(tx, id);
      const rows = await tx.query<PageRow>(
        `UPDATE pages SET name = $2, updated_at = now() WHERE id = $1
         RETURNING id, rev, content_epoch, name, data, database_id, parent_id, properties, created_at, updated_at,
           (SELECT id FROM databases WHERE page_id = pages.id) AS hosted_database_id`,
        [id, name],
      );
      return rows.length > 0 ? pageFromRow(rows[0]) : null;
    });
  }

  /**
   * Shallow-merge structured property values into a page's `properties`,
   * leaving its document content and any unmentioned properties intact.
   * Unlike {@link updateRow}, `null` is stored rather than deleting a key;
   * readers currently treat a stored `null` the same as an absent value.
   * This is how a standalone page's owner/verification are set — database rows
   * still go through {@link updateRow}. Returns the updated page, or `null` if
   * it's missing.
   */
  async setPageProperties(id: string, patch: Record<string, unknown>): Promise<StoredPage | null> {
    await this.assertNotLedgerPage(id); // LGR-3: ledger values live in properties — no direct writes
    // Read-merge-write in a transaction. We merge in JS and write the whole
    // object with a plain `$2::jsonb` replace (portable across the embedded and
    // wire-protocol PGlite backends, unlike the jsonb `||` merge operator).
    return this.pageWriteTx(async (tx) => {
      // Pin liveness against trash without changing the existing property-writer ordering.
      await this.assertPageLiveTx(tx, id);
      const current = await tx.query<PageRow>(
        'SELECT properties FROM pages WHERE id = $1 AND deleted_at IS NULL',
        [id],
      );
      if (current.length === 0) return null;
      const merged = {...parseJson<Record<string, unknown>>(current[0].properties, {}), ...patch};
      const rows = await tx.query<PageRow>(
        `UPDATE pages
           SET properties = $2::jsonb, updated_at = now()
         WHERE id = $1 AND deleted_at IS NULL
         RETURNING id, rev, content_epoch, name, data, database_id, parent_id, properties, created_at, updated_at,
           (SELECT id FROM databases WHERE page_id = pages.id) AS hosted_database_id`,
        [id, JSON.stringify(merged)],
      );
      return rows.length > 0 ? pageFromRow(rows[0]) : null;
    });
  }

  /**
   * The pages that link to `id` — its backlinks. A page links here if its
   * document holds an inline mention anchor referencing `id`, *or* its stored
   * properties reference `id` (a `relation`). A `LIKE` prefilter (over document
   * + properties) narrows the scan; {@link extractMentionIds} /
   * {@link propertiesReferencePage} then confirm a real reference so the id
   * appearing elsewhere doesn't count. Most-recently-updated first; excludes the
   * page itself.
   */
  async listBacklinks(id: string): Promise<PageMeta[]> {
    const rows = await this.db.query<PageRow>(
      `SELECT p.id, p.rev, p.name, p.listed, p.parent_id, p.properties, p.deleted_at, p.created_at, p.updated_at, p.data,
              d.id AS hosted_database_id, (p.properties->>'sys_icon') AS icon
         FROM pages p LEFT JOIN databases d ON d.page_id = p.id
        WHERE p.deleted_at IS NULL AND p.id <> $1
          AND (p.data::text LIKE $2 OR p.properties::text LIKE $2)
        ORDER BY p.updated_at DESC`,
      [id, `%${id}%`],
    );
    return rows
      .filter(
        (row) =>
          shownMentionIds(row.data).includes(id) ||
          propertiesReferencePage(parseJson<Record<string, unknown>>(row.properties, {}), id),
      )
      .map(metaFromRow);
  }

  /**
   * The whole-library page-link graph, computed on the fly (no persisted edge
   * table). One pass over every live page (standalone pages AND database rows —
   * relations are set on rows): each page's out-edges are its document
   * `@`-mentions ({@link extractMentionIds}, `kind:'mention'`) plus its property
   * references ({@link extractPropertyReferenceIds}, `kind:'relation'`). Edges
   * are kept only when the TARGET is a real live page (drops references to
   * deleted/missing pages and non-id property strings) and `from !== to`
   * (self-loops dropped).
   *
   * When `canRead` is supplied (the per-principal read gate the route threads in,
   * mirroring `/api/ai/search`), the graph is filtered default-deny: a node is
   * dropped unless it is readable, and an edge is dropped unless BOTH endpoints
   * are readable — so a restricted page can neither appear as a node nor leak via
   * an edge to/from a page you can see.
   */
  async pageGraph(canRead?: (pageId: string) => boolean | Promise<boolean>): Promise<PageGraph> {
    const rows = await this.db.query<PageRow>(
      `SELECT p.id, p.name, p.data, p.properties, (p.properties->>'sys_icon') AS icon
         FROM pages p
        WHERE p.deleted_at IS NULL`,
    );
    // The set of real, live page ids — the only valid edge targets.
    const liveIds = new Set(rows.map((r) => r.id));

    // Per-principal read filter (default-deny). Resolve the readable id set once
    // up front so edge filtering is a couple of set lookups, not an await per
    // endpoint.
    let readable: Set<string> | null = null;
    if (canRead) {
      readable = new Set<string>();
      for (const id of liveIds) {
        if (await canRead(id)) readable.add(id);
      }
    }
    const isReadable = (id: string): boolean => (readable ? readable.has(id) : true);

    const edges: PageGraphEdge[] = [];
    const seenEdge = new Set<string>();
    const pushEdge = (from: string, to: string, kind: PageGraphEdge['kind']): void => {
      if (from === to) return; // self-loop
      if (!liveIds.has(to)) return; // target deleted/missing (or not a page id)
      if (!isReadable(from) || !isReadable(to)) return; // both endpoints must be readable
      const key = `${from} ${to} ${kind}`;
      if (seenEdge.has(key)) return;
      seenEdge.add(key);
      edges.push({from, to, kind});
    };

    for (const row of rows) {
      for (const to of shownMentionIds(row.data)) pushEdge(row.id, to, 'mention');
      for (const to of extractPropertyReferenceIds(parseJson<Record<string, unknown>>(row.properties, {})))
        pushEdge(row.id, to, 'relation');
    }

    const nodes = rows.filter((row) => isReadable(row.id)).map((row) => ({id: row.id, name: row.name, icon: row.icon ?? null}));
    return {nodes, edges};
  }

  /** The ids excluded from ordinary discovery among live pages. Used by the
   * blanket-readable graph fast path so it pays one query instead of a full
   * `canListPage` authorization round-trip for every node. */
  async listUnlistedPageIds(): Promise<string[]> {
    const rows = await this.db.query<{id: string}>(
      'SELECT id FROM pages WHERE listed = FALSE AND deleted_at IS NULL',
    );
    return rows.map((row) => row.id);
  }

  /** Lock the discovered set, then discover again under the locks. FOR UPDATE
   * (not NO KEY UPDATE) conflicts with the FK KEY SHARE taken by an insertion
   * or reparent into a locked page / database. Thus no predicate/table lock is
   * needed for incoming children or rows. Membership may change while acquiring
   * locks; retry from a new transaction rather than lock additional ids out of
   * order. The singleton config lock stabilizes inherited agent-edit policy.
   * Unrelated human page writes do not touch any of these rows.
   */
  private async withAgentEditLocks<T>(
    select: (tx: Db) => Promise<{pages: string[]; databases: string[]; policy: string[]}>,
    write: (store: PageStore, policy: string[]) => Promise<T>,
    serializeRootOrder = false,
    first?: (tx: Db) => Promise<unknown>,
  ): Promise<T> {
    const changed = Symbol('agent edit membership changed');
    const normalized = (set: {pages: string[]; databases: string[]; policy: string[]}) => ({
      pages: [...new Set(set.pages)].sort(), databases: [...new Set(set.databases)].sort(),
      policy: [...new Set(set.policy)].sort(),
    });
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        return await dependencyTransaction(this.db, async (tx) => {
          await tx.query('INSERT INTO settings (key, value) VALUES (\'instance\', \'{}\'::jsonb) ON CONFLICT (key) DO NOTHING');
          await tx.query('SELECT value FROM settings WHERE key = \'instance\' FOR SHARE');
          // Root siblings have no parent row to lock; see the token branch of movePage.
          if (serializeRootOrder) await tx.query('SELECT pg_advisory_xact_lock($1)', [AGENT_ROOT_ORDER_LOCK]);
          await first?.(tx);
          // A database's page can decide for its rows, so it is held as well.
          const selected = async () => {
            const set = await select(tx);
            return normalized({...set, pages: [...set.pages, ...(await this.agentEditChainTx(tx, set.policy)).map(({id}) => id)]});
          };
          const before = await selected();
          // Every PAT operation acquires categories and UUIDs in this order.
          await tx.query('SELECT id FROM databases WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [before.databases]);
          await tx.query('SELECT id FROM pages WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [before.pages]);
          const after = await selected();
          if (JSON.stringify(before) !== JSON.stringify(after)) throw changed;
          return write(new PageStore(tx, this.sharedState, true, this.requireJsonRevision), after.policy);
        }, SEES_COMMITTED);
      } catch (error) {
        // 40P01 deadlock_detected, 40001 serialization_failure: this attempt was
        // rolled back (to its savepoint under Idempotency-Key), releasing the
        // locks it took, so the other transaction can finish before the retry.
        const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
        if (error !== changed && code !== '40P01' && code !== '40001') throw error;
      }
    }
    throw new HTTPException(409, {message: 'Concurrent page changes prevented the operation; retry the request'});
  }

  /** Read check for ids a token supplies in an order. Anything that is not a page
   * id this token can read answers false, malformed ids included. */
  private async agentOrderReader(author: Principal): Promise<(key: unknown) => Promise<boolean>> {
    const base = await this.accessBase(author);
    return async (key) => typeof key === 'string' && UUID_SHAPE.test(key) && this.canReadPage(author, key, base);
  }

  /**
   * How agents may change each of these pages. A page's own setting decides. Without one, a row
   * follows its database's page when that is set to Suggest, also through a database in a
   * database. That only ever tightens: a database's page set to Direct says nothing about its
   * rows, which then follow the library.
   */
  private async agentEditModes(tx: Db, ids: string[]): Promise<Map<string, AgentEditsMode>> {
    const chain = await this.agentEditChainTx(tx, ids);
    const {agentEdits} = await new PageStore(tx, this.sharedState, false, this.requireJsonRevision).getInstanceConfig();
    const modes = new Map<string, AgentEditsMode>();
    for (const {page, agent_edits: policy, depth, more} of chain) {
      if (depth === 0) modes.set(page, resolveAgentEdits(policy, agentEdits));
      // Anything but a plain Direct, or no end to the databases, is taken as Suggest.
      else if (policy === 'inherit' ? more && depth >= MAX_HOST_DEPTH : policy !== 'direct') modes.set(page, 'suggest');
    }
    return modes;
  }

  /** The pages, and for those without a setting of their own the pages of their databases, up
   *  to the first that has one. */
  private agentEditChainTx(tx: Db, ids: string[]): Promise<Array<{page: string; id: string; agent_edits: AgentEditsPolicy; depth: number; more: boolean}>> {
    return tx.query(
      `WITH RECURSIVE hosts AS (
         SELECT id AS page, id, agent_edits, database_id, 0 AS depth FROM pages WHERE id = ANY($1::uuid[])
         UNION ALL
         SELECT h.page, p.id, p.agent_edits, p.database_id, h.depth + 1 FROM hosts h
           JOIN databases d ON d.id = h.database_id JOIN pages p ON p.id = d.page_id
         WHERE h.agent_edits = 'inherit' AND h.depth < ${MAX_HOST_DEPTH}
       ) SELECT page, id, agent_edits, depth, database_id IS NOT NULL AS more FROM hosts ORDER BY depth`, [ids]);
  }

  private async requireAgentEditSet(tx: Db, ids: string[], includeHostedRows = false): Promise<void> {
    const rows = await tx.query<{id: string; agent_edits: AgentEditsPolicy}>(
      `WITH RECURSIVE affected AS (
         SELECT id, agent_edits FROM pages WHERE id = ANY($1::uuid[])
         UNION
         SELECT p.id, p.agent_edits FROM pages p LEFT JOIN databases d ON p.database_id = d.id
           JOIN affected a ON d.page_id = a.id OR p.parent_id = a.id
         WHERE $2::boolean AND p.deleted_at IS NULL
       ) SELECT id, agent_edits FROM affected`, [ids, includeHostedRows],
    );
    const modes = await this.agentEditModes(tx, rows.map(({id}) => id));
    for (const row of rows) {
      if (modes.get(row.id) !== 'direct') {
        throw new HTTPException(403, {
          message: 'Direct edits are disabled for one or more affected pages; submit a suggestion instead',
        });
      }
    }
  }

  private async withAgentTreeWrite<T>(id: string, restoring: boolean, write: (store: PageStore) => Promise<T>): Promise<T> {
    return this.withAgentEditLocks(async (tx) => {
      // Share the write closure, including row/host edges and restore batch
      // boundaries. Pin all dependencies; apply policy only to changed pages.
      const pages = await this.dependencyIdsTx(tx, [id]);
      const candidates = restoring ? await this.dependencyIdsTx(tx, [id], id) : pages;
      // Restoring the batch also re-enables live descendants left by legacy
      // writes or existing-content imports. Their policy must be checked too.
      // A live root is a no-op restore (404), even with suggest descendants.
      const trashedCandidates = restoring ? await tx.query<{id: string}>(
        'SELECT id FROM pages WHERE id = ANY($1::uuid[]) AND deleted_at IS NOT NULL', [candidates]) : [];
      const liveDependents = restoring ? await this.dependencyIdsTx(tx, trashedCandidates.map(p => p.id)) : pages;
      const policy = await tx.query<{id: string}>(
        `SELECT id FROM pages WHERE (id = ANY($1::uuid[]) AND $2::boolean AND deleted_at IS NOT NULL)
          OR (id = ANY($3::uuid[]) AND deleted_at IS NULL)`, [candidates, restoring, liveDependents]);
      const databases = await tx.query<{id: string}>('SELECT id FROM databases WHERE page_id = ANY($1::uuid[])', [pages]);
      return {pages, databases: databases.map(r => r.id), policy: policy.map(r => r.id)};
    }, async (store, policy) => {
      await store.requireAgentEditSet(store.db, policy);
      return write(store);
    });
  }

  /**
   * Soft-delete a page: move it (and its whole `parent_id` subtree) to the
   * trash by stamping `deleted_at`, instead of removing the rows. All affected
   * rows get the same timestamp so {@link restorePage} can bring back exactly
   * the subtree that was deleted together. Returns `true` if anything was newly
   * trashed (a no-op when the page is missing or already trashed). The page's
   * hosted databases, rows, and their descendants share the same trash batch.
   * Previously trashed rows keep their stamps and remain trashed on restore.
   */
  async deletePage(id: string, author?: Principal): Promise<boolean> {
    if (author?.verifiedVia === 'pat') return this.withAgentTreeWrite(id, false, (store) => store.deletePage(id));
    // LGR-3: ledger rows (drafts included) and the ledger host never pass through
    // the generic soft-delete — a trash restore could otherwise resurrect state
    // behind the ledger's back. Draft deletion goes through `ledger.deleteDraft`.
    await this.assertNotLedgerPage(id);
    const rows = await this.pageWriteTx(async (tx) => {
      await this.assertRowHostLiveTx(tx, id);
      const root = await tx.query<{deleted_at: unknown}>('SELECT deleted_at FROM pages WHERE id = $1', [id]);
      if (!root.length || root[0].deleted_at != null) return [];
      return this.trashPagesTx(tx, [id]);
    });
    // Trashing a page removes it from every reader's view — invalidate the live
    // read-gate cache so an open relay stops emitting its updates (Collab T1).
    if (rows.length > 0) this.bumpAccess();
    return rows.length > 0;
  }

  /** The live pages that would go to the trash together with this one, at any depth. */
  async pagesTrashedWith(id: string): Promise<string[]> {
    return dependencyTransaction(this.db, async (tx) => {
      const ids = (await this.dependencyIdsTx(tx, [id])).filter((inside) => inside !== id);
      if (!ids.length) return [];
      return (await tx.query<{id: string}>('SELECT id FROM pages WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY id', [ids])).map((row) => row.id);
    });
  }

  // NULL batch IDs are legacy SQL-writer rows only; retain their connected
  // equal-stamp assumption. Every current trash operation writes a UUID.
  // Also match the stamp: an old server can reuse stale UUIDs after rollback.
  private async dependencyIdsTx(tx: Db, ids: string[], restoreRoot?: string): Promise<string[]> {
    return (await tx.query<{id: string}>(`WITH RECURSIVE subtree(id) AS (
      SELECT id FROM pages WHERE id = ANY($1::uuid[])
      UNION SELECT p.id FROM subtree s ${dependentChildren('s', 'p', Boolean(restoreRoot))}
      ${restoreRoot ? `WHERE p.trash_batch_id = (SELECT trash_batch_id FROM pages WHERE id = $2)
        AND p.deleted_at = (SELECT deleted_at FROM pages WHERE id = $2)
        OR (p.trash_batch_id IS NULL AND (SELECT trash_batch_id FROM pages WHERE id = $2) IS NULL
          AND p.deleted_at = (SELECT deleted_at FROM pages WHERE id = $2))` : ''}
    ) SELECT id FROM subtree`, restoreRoot ? [ids, restoreRoot] : [ids])).map(row => row.id);
  }

  /** Materialize the small closure before locking. A join back to pages can
   * scan the entire workspace even when the closure contains just one leaf. */
  private async lockDependenciesTx(tx: Db, ids: string[]): Promise<void> {
    const held = new Set<string>();
    for (;;) {
      const added = (await this.dependencyIdsTx(tx, ids)).filter(id => !held.has(id));
      if (!added.length) return;
      const locked = await tx.query<{id: string}>(
        'SELECT id FROM pages WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [added]);
      for (const page of locked) held.add(page.id);
      // Re-read after waits: attachments committed before their destination
      // lock was acquired must also be pinned before the final write.
    }
  }

  private async trashPagesTx(tx: Db, ids: string[], recheck?: () => Promise<string[]>): Promise<{id: string}[]> {
    await this.lockDependenciesTx(tx, ids);
    if (recheck) {
      const lockedRoots = new Set(ids);
      ids = (await recheck()).filter(id => lockedRoots.has(id));
    }
    const liveRoots = await tx.query<{id: string}>('SELECT id FROM pages WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL', [ids]);
    if (!liveRoots.length) return [];
    const affected = await this.dependencyIdsTx(tx, liveRoots.map(row => row.id));
    return tx.query<{id: string}>('UPDATE pages SET deleted_at = now(), trash_batch_id = $2 WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL RETURNING id', [affected, randomUUID()]);
  }

  /**
   * Restore a trashed page and the descendants that were trashed together with
   * it (matched by a per-operation UUID — a child trashed in a
   * separate, earlier operation stays in the trash). Returns the restored page,
   * or `null` if it was not in the trash.
   *
   * Names are not unique (migration 0015), so a restore always keeps the page's
   * original name — even when a live page created meanwhile carries the same one.
   */
  async restorePage(id: string, author?: Principal): Promise<StoredPage | null> {
    if (author?.verifiedVia === 'pat') return this.withAgentTreeWrite(id, true, (store) => store.restorePage(id));
    const ok = await this.pageWriteTx(async (tx) => {
      try {await this.assertTrashRootTx(tx, id);}
      catch (error) {
        if (!(error instanceof TrashOperationBlockedError) || !await this.canRestoreParentCycleTx(tx, id)) throw error;
      }


      const root = await tx.query<{deleted_at: Date | string | null}>(
        'SELECT deleted_at FROM pages WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (root.length === 0 || root[0].deleted_at == null) return false;

      // The same batch-filtered dependency closure drives token admission.
      const affected = await this.dependencyIdsTx(tx, [id], id);
      await tx.query('UPDATE pages SET deleted_at = NULL, trash_batch_id = NULL, updated_at = now() WHERE id = ANY($1::uuid[])', [affected]);
      return true;
    });
    if (ok) this.bumpAccess(); // restored pages re-enter readers' views (Collab T1)
    return ok ? this.getPage(id) : null;
  }

  /** Recovery uses the same two containment edges as writes. Only a cycle
   * without a separate trashed ancestor is an independent recovery root. */
  private async canRestoreParentCycleTx(tx: Db, id: string): Promise<boolean> {
    return (await this.trashCycleGroups(tx, id)).some(group => group.includes(id));
  }

  private async parentCycleRecoveryIds(tx: Db, coveredRoots: string[] = []): Promise<string[]> {
    return (await this.trashCycleGroups(tx, undefined, coveredRoots)).map(group => group.sort()[0]);
  }

  private async trashCycleGroups(tx: Db, seed?: string, coveredRoots: string[] = []): Promise<string[][]> {
    const rows = await tx.query<{id: string; parent_id: string | null; host: string | null; deleted_at: unknown}>(
      `/* dependency-indexes */ WITH RECURSIVE ${coveredRoots.length ? `covered(id) AS (
        SELECT id FROM pages WHERE id = ANY($1::uuid[])
        UNION SELECT p.id FROM covered a ${dependentChildren('a')}
      ),` : ''} ancestors(id) AS (
        SELECT id FROM pages WHERE ${seed ? 'id = $1' : 'deleted_at IS NOT NULL'} ${coveredRoots.length ? 'AND NOT EXISTS (SELECT 1 FROM covered WHERE covered.id = pages.id)' : ''}
        UNION SELECT edge.id FROM ancestors a
        JOIN LATERAL (SELECT id, parent_id, database_id FROM pages WHERE id = a.id OFFSET 0) p ON true
        LEFT JOIN LATERAL (SELECT page_id FROM databases WHERE id = p.database_id OFFSET 0) d ON true
        CROSS JOIN LATERAL (SELECT p.parent_id AS id UNION SELECT d.page_id) edge
        WHERE edge.id IS NOT NULL
      ) SELECT p.id, p.parent_id, d.page_id AS host, p.deleted_at
        FROM ancestors a
        JOIN LATERAL (SELECT id, parent_id, database_id, deleted_at FROM pages WHERE id = a.id OFFSET 0) p ON true
        LEFT JOIN LATERAL (SELECT page_id FROM databases WHERE id = p.database_id OFFSET 0) d ON true`, seed ? [seed] : coveredRoots.length ? [coveredRoots] : [],
    );
    const pages = new Map(rows.map(row => [row.id, row]));
    const edges = new Map(rows.map(row => [row.id, [row.parent_id, row.host].filter((id): id is string => id !== null && pages.has(id))]));
    const reverse = new Map<string, string[]>();
    for (const [id, parents] of edges) for (const parent of parents) {const list = reverse.get(parent) ?? []; list.push(id); reverse.set(parent, list);}
    // Iterative Kosaraju avoids JS stack overflow for deep imported trees.
    const seen = new Set<string>(); const order: string[] = [];
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      const stack: [string, boolean][] = [[row.id, false]];
      while (stack.length) {
        const [id, done] = stack.pop()!;
        if (done) {order.push(id); continue;}
        if (seen.has(id)) continue;
        seen.add(id); stack.push([id, true]);
        for (const parent of edges.get(id) ?? []) if (!seen.has(parent)) stack.push([parent, false]);
      }
    }
    seen.clear(); const groups: string[][] = [];
    for (const id of order.reverse()) {
      if (seen.has(id)) continue;
      const group: string[] = []; const stack = [id]; seen.add(id);
      while (stack.length) {const next = stack.pop()!; group.push(next); for (const child of reverse.get(next) ?? []) if (!seen.has(child)) {seen.add(child); stack.push(child);}}
      if (group.length === 1 && !edges.get(id)?.includes(id)) continue;
      const members = new Set(group); const ancestors = [...group]; const visited = new Set(group); let blocked = false;
      for (let i = 0; i < ancestors.length; i++) for (const parent of edges.get(ancestors[i]) ?? []) {
        if (visited.has(parent)) continue;
        visited.add(parent); ancestors.push(parent);
        if (!members.has(parent) && pages.get(parent)?.deleted_at != null) blocked = true;
      }
      if (!blocked) {const trashed = group.filter(id => pages.get(id)?.deleted_at != null); if (trashed.length) groups.push(trashed);}
    }
    return groups;
  }

  private async assertTrashRootTx(tx: Db, id: string): Promise<void> {
    try { await this.assertRowHostLiveTx(tx, id); }
    catch (error) {
      if (error instanceof PageTrashedError) throw new TrashOperationBlockedError('ancestor');
      throw error;
    }
  }

  /** All trashed dependents, including those reached through database hosts. */
  private trashDependentsSql(): string {
    return `WITH RECURSIVE dependents(id) AS (
      SELECT child.id FROM pages root ${dependentChildren('root', 'child')}
      WHERE root.deleted_at IS NOT NULL
      UNION
      SELECT child.id FROM dependents a ${dependentChildren('a', 'child')}
    )`;
  }

  /**
   * List only independent trash roots across parent and database-host edges
   * at every depth, most-recently-deleted first. A row deleted on its
   * own appears here (it can be restored back into its database), but rows whose
   * host page was deleted do not — they ride along with the host and reappear
   * when it is restored.
   */
  async listTrash(): Promise<PageMeta[]> {
    return dependencyTransaction(this.db, async tx => {
      const rows = await tx.query<PageRow>(
        `${this.trashDependentsSql()}
       SELECT p.id, p.rev, p.name, p.listed, p.parent_id, p.deleted_at, p.created_at, p.updated_at, d.id AS hosted_database_id,
              (p.properties->>'sys_icon') AS icon
       FROM pages p
       LEFT JOIN databases d ON d.page_id = p.id
       WHERE p.deleted_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM dependents WHERE dependents.id = p.id)
       ORDER BY p.deleted_at DESC`,
      );
      const cycles = await this.parentCycleRecoveryIds(tx, rows.map(row => row.id));
      if (cycles.length) {
        rows.push(...await tx.query<PageRow>(
          `WITH RECURSIVE covered(id) AS (
          SELECT id FROM pages WHERE id = ANY($1::uuid[])
          UNION SELECT p.id FROM covered a ${dependentChildren('a')}
        ) SELECT p.id, p.rev, p.name, p.listed, p.parent_id, p.deleted_at, p.created_at, p.updated_at,
            d.id AS hosted_database_id, (p.properties->>'sys_icon') AS icon
          FROM pages p LEFT JOIN databases d ON d.page_id = p.id
          WHERE p.id = ANY($2::uuid[]) AND NOT EXISTS (SELECT 1 FROM covered c WHERE c.id = p.id)`,
          [rows.map(row => row.id), cycles],
        ));
        rows.sort((a, b) => new Date(b.deleted_at!).getTime() - new Date(a.deleted_at!).getTime());
      }
      return rows.map(metaFromRow);
    });
  }

  /** Purge a fully trashed dependency subtree. Refuse if any cascade target
   *  was independently restored: a live page must never be hard-deleted. */
  async purgePage(id: string): Promise<boolean> {
    // LGR-3 defense-in-depth: ledger pages can never be soft-deleted (see
    // deletePage), so none should ever sit in the trash — but a purge must still
    // refuse to hard-delete one under any circumstance.
    await this.assertNotLedgerPage(id);
    return this.pageWriteTx(async tx => {
      try {await this.assertTrashRootTx(tx, id);}
      catch (error) {if (!(error instanceof TrashOperationBlockedError) || !await this.canRestoreParentCycleTx(tx, id)) throw error;}
      await this.lockDependenciesTx(tx, [id]);
      const ids = await this.dependencyIdsTx(tx, [id]);
      const pages = await tx.query<{id: string; name: string | null; deleted_at: unknown}>(
        'SELECT id, name, deleted_at FROM pages WHERE id = ANY($1::uuid[])', [ids]);
      if (!pages.some(page => page.id === id && page.deleted_at != null)) return false;
      const live = pages.find(page => page.deleted_at == null);
      if (live) throw new TrashOperationBlockedError('live-descendant', {id: live.id, name: live.name});
      return (await tx.query('DELETE FROM pages WHERE id = $1 AND deleted_at IS NOT NULL RETURNING id', [id])).length > 0;
    });
  }

  /**
   * SQL fragment excluding ledger pages from a bulk trash purge (LGR-3): the
   * four ledger databases' rows and the ledger host page are never touched, no
   * matter how they might have entered the trash. Returns `''` (no ledger) or an
   * `AND …` clause plus its parameters, starting at placeholder `$«from»`.
   */
  private async ledgerPurgeExclusion(from: number): Promise<{clause: string; params: unknown[]}> {
    const ids = await this.ledgerIds();
    if (!ids) return {clause: '', params: []};
    const dbIds = [ids.accounts, ids.transactions, ids.postings, ids.reconciliations];
    const pageIds = [ids.hostPageId, ids.hostPages.accounts, ids.hostPages.transactions, ids.hostPages.postings, ids.hostPages.reconciliations];
    const dbPh = dbIds.map((_, i) => `$${from + i}`).join(', ');
    const pagePh = pageIds.map((_, i) => `$${from + dbIds.length + i}`).join(', ');
    return {
      clause: ` AND (database_id IS NULL OR database_id NOT IN (${dbPh})) AND id NOT IN (${pagePh})`,
      params: [...dbIds, ...pageIds],
    };
  }

  /** Permanently delete everything currently in the trash. Returns the count of
   *  pages removed, including dependent pages. */
  async emptyTrash(): Promise<number> {
    return this.purgeExpired(0);
  }

  /**
   * The cleanup job: permanently delete trashed pages whose `deleted_at` is
   * older than `retentionMs`. `retentionMs <= 0` purges the whole trash at the
   * next sweep (no retention). Returns the count of removed pages, including dependents.
   */
  async purgeExpired(retentionMs: number): Promise<number> {
    return (await this.purgeTrash(retentionMs)).purged;
  }

  /** Detailed lifecycle result; legacy numeric methods preserve their contract. */
  async purgeTrash(retentionMs = 0): Promise<TrashPurgeResult> {
    const excl = await this.ledgerPurgeExclusion(3);
    const cutoff = Math.max(0, Math.trunc(retentionMs));
    const candidates = `WITH root_ids(id) AS (SELECT unnest($2::uuid[]))
      SELECT id, name FROM pages JOIN root_ids USING (id) WHERE deleted_at IS NOT NULL
      AND deleted_at <= now() - ($1::bigint * interval '1 millisecond')${excl.clause}`;
    return this.pageWriteTx(async tx => {
      const readCandidates = async () => {
        const eligible = await tx.query(`SELECT id FROM pages WHERE deleted_at IS NOT NULL
          AND deleted_at <= now() - ($1::bigint * interval '1 millisecond') ORDER BY deleted_at LIMIT 1`, [cutoff]);
        if (!eligible.length) return [];
        const ordinary = await tx.query<{id: string}>(`${this.trashDependentsSql()}
          SELECT id FROM pages WHERE deleted_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM dependents WHERE dependents.id = pages.id)`);
        const covered = ordinary.map(row => row.id);
        const cycles = await this.parentCycleRecoveryIds(tx, covered);
        return tx.query<{id: string; name: string | null}>(candidates, [cutoff, [...covered, ...cycles], ...excl.params]);
      };
      const roots = await readCandidates();
      const result: TrashPurgeResult = {purged: 0, blockedCount: 0, blocked: []};
      if (!roots.length) return result;
      const rootIds = roots.map(root => root.id);
      const closure = `WITH RECURSIVE affected(root, id) AS (
        SELECT id, id FROM pages WHERE id = ANY($1::uuid[])
        UNION SELECT a.root, p.id FROM affected a ${dependentChildren('a')}
      )`;
      // Pin the entire selected set in the same global order as manual trash.
      // Revisit after waits to include attachments committed before their parent
      // lock was acquired. New independent roots wait for the next sweep.
      await this.lockDependenciesTx(tx, rootIds);
      // Recheck after waits without admitting new independent roots.
      const selected = new Set(rootIds);
      const active = (await readCandidates()).filter(root => selected.has(root.id));
      if (!active.length) return result;
      const membership = await tx.query<{root: string; id: string}>(`${closure} SELECT root, id FROM affected`, [active.map(root => root.id)]);
      const states = await tx.query<{id: string; live: boolean}>(
        'SELECT id, deleted_at IS NULL AS live FROM pages WHERE id = ANY($1::uuid[])', [[...new Set(membership.map(row => row.id))]]);
      const liveById = new Map(states.map(row => [row.id, row.live]));
      const members = membership.filter(row => liveById.has(row.id)).map(row => ({...row, live: liveById.get(row.id)!}));
      const byRoot = new Map<string, string[]>();
      const owners = new Map<string, string[]>();
      const blocked = new Set<string>();
      for (const member of members) {
        const pages = byRoot.get(member.root) ?? []; pages.push(member.id); byRoot.set(member.root, pages);
        const roots = owners.get(member.id) ?? []; roots.push(member.root); owners.set(member.id, roots);
        if (member.live) blocked.add(member.root);
      }
      // A page can have both a parent and a database host. Protect overlapping
      // roots too: deleting a shared member must not hollow out a blocked root.
      const queue = [...blocked];
      const visited = new Set<string>();
      for (let i = 0; i < queue.length; i++) {
        for (const id of byRoot.get(queue[i]) ?? []) {
          if (visited.has(id)) continue;
          visited.add(id);
          for (const root of owners.get(id) ?? []) if (!blocked.has(root)) {blocked.add(root); queue.push(root);}
        }
      }
      result.blocked = active.filter(root => blocked.has(root.id));
      result.blockedCount = result.blocked.length;
      const ids = [...new Set(members.filter(member => !blocked.has(member.root)).map(member => member.id))];
      if (ids.length) result.purged = (await tx.query('DELETE FROM pages WHERE id = ANY($1::uuid[]) AND deleted_at IS NOT NULL RETURNING id', [ids])).length;
      return result;
    });
  }

  /**
   * Auto-expiry (TTL) sweep: for every database whose
   * {@link DatabaseSchema.autoExpiry} resolves to an active rule
   * ({@link resolveAutoExpiry}), soft-delete its rows whose expiry-basis
   * timestamp is at or before `now − days`. Rows are moved to the trash — the
   * same restorable soft-delete {@link deletePage} performs (`deleted_at` set),
   * NEVER hard-deleted here; the later {@link purgeExpired} sweep decides when a
   * trashed row is finally purged.
   *
   * Each database is swept in isolation, scoped strictly to its own
   * `database_id`, so one database's TTL can never touch another's rows. `now`
   * is injectable for deterministic tests (defaults to the wall clock). Returns
   * the number of rows newly trashed across all databases.
   *
   * Basis handling:
   *  - `created` / `lastEdited` → select expired ids, then use locked subtree trash.
   *    A trashed host blocks retention writes until restored.
   *  - a `date` property id → a bounded scan of the database's live rows, parsing
   *    the stored value ({@link dateStart} + {@link parseDay}) and trashing those
   *    on/before the cutoff day. (A `created_time` property basis collapses to
   *    `created` in {@link resolveAutoExpiry}, so it never reaches the scan.)
   */
  async sweepExpiredRows(opts: {now?: Date; signal?: AbortSignal} = {}): Promise<number> {
    const now = opts.now ?? new Date();
    const dbRows = await this.db.query<DatabaseRowRecord>(
      'SELECT id, page_id, name, schema, created_at, updated_at, rev FROM databases',
    );
    let trashed = 0;
    for (const raw of dbRows) {
      if (opts.signal?.aborted) break;
      // LGR-3 (defence in depth): never TTL-sweep ledger rows. Transitively safe
      // today — the seeded schemas set no `autoExpiry`, and `updateDatabase`
      // refuses to add one — but a retention rule reaching posted history would
      // be silent, unaudited data loss, so the sweep refuses it structurally
      // rather than relying on two other guards staying correct.
      if (await this.isLedgerDatabase(raw.id)) continue;
      if (opts.signal?.aborted) break;
      const schema = parseJson<DatabaseSchema>(raw.schema, EMPTY_SCHEMA);
      const rule = resolveAutoExpiry(schema);
      if (!rule) continue;
      const cutoffIso = new Date(now.getTime() - rule.days * 86_400_000).toISOString();
      try {
        trashed += await this.pageWriteTx(async tx => {
          await this.assertDatabaseHostLiveTx(tx, raw.id);
          const selectExpired = async (): Promise<string[]> => {
            let expired: string[];
            if (rule.kind === 'created' || rule.kind === 'lastEdited') {
              const col = rule.kind === 'created' ? 'created_at' : 'updated_at';
              expired = (await tx.query<{id: string}>(
                `SELECT id FROM pages WHERE database_id = $1 AND deleted_at IS NULL AND ${col} <= $2::timestamptz`,
                [raw.id, cutoffIso],
              )).map(row => row.id);
            } else {
              // Date-property expiry retains the existing local-day semantics.
              const scan = await tx.query<{id: string; properties?: Record<string, unknown> | string | null}>(
                'SELECT id, properties FROM pages WHERE database_id = $1 AND deleted_at IS NULL', [raw.id],
              );
              expired = scan.flatMap(row => {
                const day = parseDay(dateStart(parseJson<Record<string, unknown>>(row.properties, {})[rule.propertyId]));
                return day && day.getTime() <= new Date(cutoffIso).getTime() ? [row.id] : [];
              });
            }
            return expired;
          };
          const expired = await selectExpired();
          if (!expired.length) return 0;
          const changed = new Set((await this.trashPagesTx(tx, expired, selectExpired)).map(row => row.id));
          return expired.filter(id => changed.has(id)).length;
        });
      } catch (error) { if (!(error instanceof PageTrashedError)) throw error; }
    }
    // Trashed rows leave every reader's view — invalidate the live read-gate cache
    // (Collab T1), matching deletePage's bumpAccess.
    if (trashed > 0) this.bumpAccess();
    return trashed;
  }

  // ── Databases ──────────────────────────────────────────────────────────────

  /**
   * Create a database owned by an existing host page (1:1). The host page keeps
   * its own content; this only records the database definition and links it.
   */
  async createDatabase(input: DatabaseInput, author?: Principal): Promise<StoredDatabase> {
    const id = input.id ?? randomUUID();
    return this.pageWriteTx(async (tx) => {
      if (input.newPage) {
        // The lock upsertPageTx takes for a page that isn't there yet, taken before looking.
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [input.pageId]);
        const there = await tx.query('SELECT 1 FROM pages WHERE id = $1', [input.pageId]);
        if (there.length > 0) {
          await this.assertPageLiveTx(tx, input.pageId);
          const hosted = await new PageStore(tx).getDatabaseByPage(input.pageId);
          if (hosted) return hosted;
          throw new HTTPException(409, {message: 'that page exists and hosts no database'});
        }
        const {name, parentId} = input.newPage;
        await this.upsertPageTx(tx, input.pageId, {id: input.pageId, name, data: emptyPageSnapshot(), ...(parentId ? {parentId} : {})}, author);
      }
      await this.assertPageLiveTx(tx, input.pageId);
      return this.insertDatabaseTx(tx, id, input);
    });
  }

  private async insertDatabaseTx(tx: Db, id: string, {pageId, name, schema}: DatabaseInput): Promise<StoredDatabase> {
    const rows = await tx.query<DatabaseRowRecord>(
      `INSERT INTO databases (id, page_id, name, schema, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, now())
       RETURNING id, page_id, name, schema, created_at, updated_at, rev`,
      [id, pageId, name ?? null, JSON.stringify(schema ?? EMPTY_SCHEMA)],
    );
    return databaseFromRow(rows[0]);
  }

  /** Fetch a database by id, or `null` if it does not exist. */
  async getDatabase(id: string): Promise<StoredDatabase | null> {
    const rows = await this.db.query<DatabaseRowRecord>(
      'SELECT id, page_id, name, schema, created_at, updated_at, rev FROM databases WHERE id = $1',
      [id],
    );
    return rows.length > 0 ? databaseFromRow(rows[0]) : null;
  }

  /** Fetch the database hosted by a page, or `null` if the page hosts none. */
  async getDatabaseByPage(pageId: string): Promise<StoredDatabase | null> {
    const rows = await this.db.query<DatabaseRowRecord>(
      'SELECT id, page_id, name, schema, created_at, updated_at, rev FROM databases WHERE page_id = $1',
      [pageId],
    );
    return rows.length > 0 ? databaseFromRow(rows[0]) : null;
  }

  /** Count non-deleted rows in one database (FORM-1 submission ceiling). */
  async countActiveRows(databaseId: string): Promise<number> {
    const rows = await this.db.query<{n: number | string}>(
      'SELECT count(*) AS n FROM pages WHERE database_id = $1 AND deleted_at IS NULL',
      [databaseId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** Count active rows attributed to one database form view, excluding legacy markers. */
  async countDatabaseFormResponses(databaseId: string, viewId: string): Promise<number> {
    const rows = await this.db.query<{n: number | string}>(
      `SELECT count(*) AS n FROM pages
       WHERE database_id = $1
         AND deleted_at IS NULL
         AND properties -> $2::text ->> $3::text = $4`,
      [databaseId, FORM_SUBMISSION_PROPERTY_ID, DATABASE_FORM_MARKER_VIEW_KEY, viewId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** Update a database's name and/or schema. Only provided fields change. */
  async updateDatabase(id: string, patch: DatabaseUpdate): Promise<StoredDatabase | null> {
    await this.assertNotLedgerDatabase(id); // LGR-3: the seeded schemas are enforcement-relevant
    return this.pageWriteTx(async (tx) => {
      await this.assertDatabaseHostLiveTx(tx, id);
      const {expectedRev} = patch;
      if (expectedRev !== undefined && (!Number.isSafeInteger(expectedRev) || expectedRev <= 0)) {
        throw new InvalidDatabaseRevisionError('expectedRev must be a positive safe integer');
      }
      // Hold the same lock as form publication across comparison, revision
      // increment and capability cleanup, including when the patch is a no-op.
      const values = [id, patch.name !== undefined, patch.name ?? null, patch.schema === undefined ? null : JSON.stringify(patch.schema)];
      const [prior] = await tx.query<DatabaseRowRecord & {unchanged: boolean}>(
        `SELECT id, page_id, name, schema, created_at, updated_at, rev,
                (NOT $2 OR name IS NOT DISTINCT FROM $3) AND
                schema IS NOT DISTINCT FROM COALESCE($4::jsonb, schema) AS unchanged
           FROM databases WHERE id = $1 FOR UPDATE`,
        values,
      );
      if (!prior) return null;
      if (prior.unchanged) return databaseFromRow(prior);
      if (expectedRev !== undefined && expectedRev !== Number(prior.rev)) {
        throw new DatabaseRevisionConflictError(databaseFromRow(prior), expectedRev);
      }
      const rows = await tx.query<DatabaseRowRecord>(
        `UPDATE databases
            SET name = CASE WHEN $2 THEN $3 ELSE name END, schema = COALESCE($4::jsonb, schema), updated_at = now()
          WHERE id = $1
          RETURNING id, page_id, name, schema, created_at, updated_at, rev`,
        values,
      );

      // F-4: publication state is separate from the schema, but deleting a form
      // view (or retyping it away from `form`) revokes that view's capability in
      // the SAME transaction as the schema write. A duplicated view has a fresh id,
      // so it never aliases the source view's row here.
      if (patch.schema !== undefined) {
        const formViewCounts = new Map<string, number>();
        if (Array.isArray(patch.schema.views)) {
          for (const view of patch.schema.views) {
            if (view && typeof view === 'object' && view.type === 'form' && typeof view.id === 'string') {
              formViewCounts.set(view.id, (formViewCounts.get(view.id) ?? 0) + 1);
            }
          }
        }
        // A duplicate id is not a stable publication binding. Revoke it now so
        // removing one duplicate later cannot silently reactivate the old link.
        const liveFormViewIds = [...formViewCounts]
          .filter(([, count]) => count === 1)
          .map(([viewId]) => viewId);
        await tx.query(
          `DELETE FROM database_form_capabilities capabilities
           WHERE capabilities.database_id = $1
             AND NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements_text($2::jsonb) live(view_id)
               WHERE live.view_id = capabilities.view_id
             )`,
          [id, JSON.stringify(liveFormViewIds)],
        );
      }
      return databaseFromRow(rows[0]);
    });
  }

  /** Read the at-rest SHA-256 digest for one published database form view. */
  async getDatabaseFormCapabilityHash(databaseId: string, viewId: string): Promise<string | null> {
    const rows = await this.db.query<{capability_hash: string}>(
      `SELECT capability_hash FROM database_form_capabilities
       WHERE database_id = $1 AND view_id = $2`,
      [databaseId, viewId],
    );
    return rows[0]?.capability_hash ?? null;
  }

  /** First-publish or rotate one database form capability digest. */
  async setDatabaseFormCapabilityHash(databaseId: string, viewId: string, capabilityHash: string, by?: Principal): Promise<boolean> {
    return this.pageWriteTx(async (tx) => {
      await this.assertDatabaseHostLiveTx(tx, databaseId);
      // Serialize publication with updateDatabase's schema write. Without this
      // lock, a concurrent deleteView could revoke and then lose a late INSERT,
      // leaving a dormant capability that reactivates if the id is ever reused.
      const rows = await tx.query<DatabaseRowRecord>(
        `SELECT id, page_id, name, schema, created_at, updated_at, rev
         FROM databases WHERE id = $1 FOR UPDATE`,
        [databaseId],
      );
      if (rows.length === 0) return false;
      const database = databaseFromRow(rows[0]);
      await this.requireStillWriteTx(tx, database.pageId, by);
      const matching = Array.isArray(database.schema.views)
        ? database.schema.views.filter((view) =>
          view && typeof view === 'object' && view.id === viewId && view.type === 'form',
        )
        : [];
      if (matching.length !== 1) return false;

      const stored = await tx.query<{view_id: string}>(
        `INSERT INTO database_form_capabilities (database_id, view_id, capability_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT (database_id, view_id) DO UPDATE
           SET capability_hash = EXCLUDED.capability_hash, updated_at = now()
         RETURNING view_id`,
        [databaseId, viewId, capabilityHash],
      );
      return stored.length === 1;
    });
  }

  /** Revoke one database form capability. */
  async revokeDatabaseFormCapability(databaseId: string, viewId: string): Promise<boolean> {
    return this.pageWriteTx(async (tx) => {
      await this.assertDatabaseHostLiveTx(tx, databaseId);
      const rows = await tx.query<{view_id: string}>(
        `DELETE FROM database_form_capabilities
         WHERE database_id = $1 AND view_id = $2 RETURNING view_id`,
        [databaseId, viewId],
      );
      return rows.length > 0;
    });
  }

  /** Delete a database and (by cascade) all of its row pages. */
  async deleteDatabase(id: string): Promise<boolean> {
    await this.assertNotLedgerDatabase(id); // LGR-3: a cascade here would erase posted history
    return this.pageWriteTx(async (tx) => {
      await this.assertDatabaseHostLiveTx(tx, id);
      const rows = await tx.query('DELETE FROM databases WHERE id = $1 RETURNING id', [id]);
      return rows.length > 0;
    });
  }

  // ── Database rows (pages tagged with a database_id) ──────────────────────────

  /**
   * List a database's rows in manual order, projected for table/list rendering:
   * page title + manual `properties` + `exports` (named reactive cell values
   * pulled from each row page's snapshot). Ordered by `position` (set on insert
   * and rewritten by {@link reorderRows}), `created_at` breaking ties — so a
   * routine cell edit never reshuffles the list (unlike an updated-at order).
   */
  async listRows(databaseId: string): Promise<DatabaseRow[]> {
    const rows = await this.db.query<PageRow>(
      `SELECT id, rev, content_epoch, name, data, properties, parent_id, created_at, updated_at
       FROM pages WHERE database_id = $1 AND deleted_at IS NULL ORDER BY position ASC, created_at ASC`,
      [databaseId],
    );
    return rows.map(rowFromPage);
  }

  /**
   * Create a row: a fresh page tagged with `database_id`, appended at the bottom
   * of the database's manual order. `input.parentId` nests it under another row
   * as a sub-item. Returns the page.
   */
  async createRow(
    databaseId: string,
    input?: RowInput,
    author?: Principal,
  ): Promise<StoredPage>;
  async createRow(
    databaseId: string,
    input: RowInput,
    author: Principal | undefined,
    opts: CreateRowOptions & {idempotency: NonNullable<CreateRowOptions['idempotency']>},
  ): Promise<CreateRowResult>;
  async createRow(
    databaseId: string,
    input: RowInput = {},
    author?: Principal,
    opts?: CreateRowOptions,
  ): Promise<StoredPage | CreateRowResult> {
    // LGR-3: ledger rows are minted only by `LedgerStore` (which writes inside
    // its own transaction, never through here) — every other caller is rejected,
    // in server AND browser-local mode alike.
    await this.assertNotLedgerDatabase(databaseId);
    const scope = opts?.idempotency?.scope.trim();
    const clientKey = opts?.idempotency?.key.trim();
    if (scope && clientKey) {
      return this.pageWriteTx(async (tx) => {
        if (input.copyOf || input.restrictIfPublic) await lockAccessTree(tx);
        await this.assertDatabaseHostLiveTx(tx, databaseId);
        if (opts?.formPageId) await this.assertPageLiveTx(tx, opts.formPageId);
        const databaseForm = opts?.databaseForm;
        if (databaseForm) {
          const marker = input.properties?.[FORM_SUBMISSION_PROPERTY_ID] as Partial<DatabaseFormSubmissionMarker> | undefined;
          if (
            marker?.submittedViaViewId !== databaseForm.viewId
            || typeof marker.submittedAt !== 'string'
          ) {
            throw new DatabaseFormAccessLostError();
          }
          // Serialize fresh submissions with capability rotation/revocation and
          // every other submission through this view. Re-checking the digest here
          // closes the route-check/create TOCTOU window.
          const publication = await tx.query<{view_id: string}>(
            `SELECT view_id FROM database_form_capabilities
             WHERE database_id = $1 AND view_id = $2 AND capability_hash = $3
             FOR UPDATE`,
            [databaseId, databaseForm.viewId, databaseForm.capabilityHash],
          );
          if (publication.length !== 1) throw new DatabaseFormAccessLostError();
        }

        return claimKeyedCreate(tx, scope, clientKey, async (id) => {
          if (databaseForm) {
            const counts = await tx.query<{n: number | string}>(
              `SELECT count(*) AS n FROM pages
               WHERE database_id = $1
                 AND deleted_at IS NULL
                 AND properties -> $2::text ->> $3::text = $4`,
              [databaseId, FORM_SUBMISSION_PROPERTY_ID, DATABASE_FORM_MARKER_VIEW_KEY, databaseForm.viewId],
            );
            if (Number(counts[0]?.n ?? 0) >= databaseForm.maxResponses) {
              throw new DatabaseFormResponseLimitError();
            }
          }
          return this.createRowTx(tx, id, databaseId, input, author);
        });
      });
    }
    return this.pageWriteTx((tx) => this.createRowTx(tx, randomUUID(), databaseId, input, author));
  }

  /** Row insert body, shared by ordinary creates and atomic idempotent creates. */
  private async createRowTx(
    tx: Db,
    id: string,
    databaseId: string,
    input: RowInput,
    author?: Principal,
    writtenBy = verifiedSubject(author),
  ): Promise<StoredPage> {
    // Neither is set for the answers to a form, which come from people who can't write here.
    if (input.copyOf || input.restrictIfPublic) {
      await lockAccessTree(tx);
      const host = author ? await this.hostPageTx(tx, databaseId) : null;
      if (host) await this.requireStillWriteTx(tx, host, author);
    }
    await this.assertDatabaseHostLiveTx(tx, databaseId);
    if (input.parentId) await this.assertPageLiveTx(tx, input.parentId);
    // A fresh row has no prior content, so every block is stamped "now" and
    // attributed to its (verified) creator (OB-170).
    const stamped = stampSnapshotMtimes(null, input.data ?? emptyPageSnapshot(), new Date().toISOString());
    const data = stampSnapshotAuthors(null, stamped, writtenBy);
    const start = await this.startAccessTx(tx, {id, up: input.copyOf ? await this.hostPageTx(tx, databaseId) : null, row: true}, input.copyOf);
    const {visibility, ownAccess} = input.restrictIfPublic && (await this.sharesNewRowTx(tx, databaseId))
      ? {visibility: 'restricted' as const, ownAccess: false} : start;
    const rows = await tx.query<PageRow>(
      `INSERT INTO pages (id, name, data, database_id, parent_id, properties, visibility, own_access, listed, position, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, $6, $5::jsonb, $7, $8, $9,
         (SELECT COALESCE(MAX(position), -1) + 1 FROM pages WHERE database_id = $4), now())
       RETURNING id, rev, content_epoch, name, data, database_id, parent_id, properties, created_at, updated_at, NULL AS hosted_database_id`,
      [
        id,
        input.name ?? null,
        JSON.stringify(data),
        databaseId,
        JSON.stringify(input.properties ?? {}),
        input.parentId ?? null,
        visibility,
        ownAccess,
        start.listed,
      ],
    );
    if (input.copyOf) await this.keepWithMakerTx(tx, id, author);
    return visibility === 'restricted' ? {...pageFromRow(rows[0]), restricted: true} : pageFromRow(rows[0]);
  }

  /** Whether a new row could be read by people who are not members, or by somebody the
   *  pages above it are shared with. */
  private async sharesNewRowTx(tx: Db, databaseId: string): Promise<boolean> {
    await lockAccessTree(tx);
    const host = await this.hostPageTx(tx, databaseId);
    if (!host) return true;
    const {visibility, grants} = accessAt(await readAccessNodes(tx, [host]), {id: databaseId, up: host, row: true}, await this.libraryVisibility(tx));
    return opensToVisitors(visibility) || grants.length > 0;
  }

  private async hostPageTx(tx: Db, databaseId: string): Promise<string | null> {
    return (await tx.query<{page_id: string}>('SELECT page_id FROM databases WHERE id = $1', [databaseId]))[0]?.page_id ?? null;
  }

  /**
   * The setting that a new page or row starts with. A copy is as closed as its original,
   * and as much left out of lists, and `apart` keeps the page out of what is shared around it. Holds the tree's lock, so
   * that a share made at the same moment either counts here or finds the new page there.
   */
  private async startAccessTx(
    tx: Db, at: Pick<AccessNode, 'id' | 'up' | 'row'>, copyOf: string | undefined, apart = false,
  ): Promise<{visibility: PageVisibility; ownAccess: boolean; listed: boolean}> {
    const up = at.up && plainId(at.up);
    const none = {visibility: 'inherit' as const, ownAccess: false, listed: true};
    if (!copyOf && !(apart && up)) return none;
    await lockAccessTree(tx);
    const original = copyOf && plainId(copyOf);
    const nodes = await readAccessNodes(tx, [original, up].filter((id): id is string => !!id));
    if (original && !nodes.has(original)) throw new HTTPException(404, {message: 'the page to copy was not found'});
    const from = original ? nodes.get(original)! : none;
    return {...settingOfCopy({...from, ownAccess: from.ownAccess || apart}, nodes, {...at, up}, await this.libraryVisibility(tx)), listed: from.listed};
  }

  /** Somebody who was only added to pages by name can open the copy they made of one, or
   *  the page they let an app make under one. */
  private async keepWithMakerTx(tx: Db, id: string, author?: Principal): Promise<void> {
    if ((author?.verifiedVia !== 'jws' && author?.verifiedVia !== 'device') || !author.subject) return;
    const can = await this.accessCheck(tx, author, {nodes: await readAccessNodes(tx, [id])});
    if (can(id).canWrite) return;
    await tx.query('INSERT INTO page_acl (page_id, subject, level, invited_by) VALUES ($1, $2, \'write\', $2)', [id, author.subject]);
  }

  private async libraryVisibility(tx: Db): Promise<EffectiveVisibility> {
    return (await new PageStore(tx).getInstanceConfig()).defaultVisibility ?? 'members';
  }

  /** What a principal can do on each of the pages that were read. */
  private async accessCheck(tx: Db, principal: Principal, {nodes}: {nodes: AccessNodes}): Promise<(id: string, then?: {node: StoredAccessNode; access: PageAccess}) => Decision> {
    const base = await new PageStore(tx).accessBase(principal);
    const access = foldAccess(nodes, base.full.defaultVisibility ?? 'members');
    // With the same people and settings, a page gets the same decision.
    const known = perList<PageAccess['grants'], Map<string, Decision>>(() => new Map());
    return (id, then = {node: nodes.get(id)!, access: access(id)!}) => {
      const {node, access: {grants, visibility}} = then;
      const same = `${node.visibility} ${visibility} ${node.trashed}`;
      const decisions = known(grants);
      let decision = decisions.get(same);
      if (!decision) decisions.set(same, decision = this.decide(principal, node, then.access, base));
      return decision;
    };
  }

  /**
   * Set the manual order of a database's rows. `orderedIds` is the full list of
   * its row ids in the desired order; each is renumbered to its index. Runs in
   * one transaction so the list never observes a half-reorder. Ids not belonging
   * to the database are ignored. Returns `true` once applied.
   */
  async reorderRows(databaseId: string, orderedIds: string[], author?: Principal): Promise<boolean> {
    if (author?.verifiedVia === 'pat') {
      if (!isStringArray(orderedIds)) {
        throw new HTTPException(400, {message: 'orderedIds must be an array of row ids'});
      }
      return this.withAgentEditLocks(async (tx) => {
        const databases = await tx.query<{id: string; page_id: string}>('SELECT id, page_id FROM databases WHERE id = $1', [databaseId]);
        const rows = await tx.query<{id: string}>('SELECT id FROM pages WHERE database_id = $1 AND deleted_at IS NULL', [databaseId]);
        const pages = [...databases.map(d => d.page_id), ...rows.map(r => r.id)];
        return {pages, databases: databases.map(d => d.id), policy: pages};
      }, async (store, policy) => {
        const rows = await store.db.query<{id: string}>('SELECT id FROM pages WHERE database_id = $1 AND deleted_at IS NULL', [databaseId]);
        // As in the token branch of movePage: readability first, one answer.
        const readable = await store.agentOrderReader(author);
        for (const key of orderedIds) {
          if (!await readable(key)) {
            throw new HTTPException(403, {
              message: 'Cannot reorder rows this token cannot read; list rows again and send only those ids',
            });
          }
        }
        if (new Set(orderedIds).size !== orderedIds.length || orderedIds.some(id => !rows.some(r => r.id === id))) {
          throw new HTTPException(400, {
            message: 'Row order must contain unique live rows of this database; list rows again and retry',
          });
        }
        await store.requireAgentEditSet(store.db, policy);
        return store.reorderRows(databaseId, orderedIds);
      });
    }
    await this.assertNotLedgerDatabase(databaseId); // LGR-3: managed rows aren't user-orderable
    await this.pageWriteTx(async (tx) => {
      await this.assertDatabaseHostLiveTx(tx, databaseId);
      for (let i = 0; i < orderedIds.length; i += 1) {
        // No-op-skip (ER-9): the `position IS DISTINCT FROM $3` guard (the pattern
        // `upsertPage` uses) writes only rows that actually moved, so a reorder that
        // leaves most rows in place doesn't leak a dead MVCC tuple per row (PGlite has
        // no autovacuum, OB-164).
        await tx.query('UPDATE pages SET position = $3 WHERE id = $1 AND database_id = $2 AND deleted_at IS NULL AND position IS DISTINCT FROM $3', [
          orderedIds[i],
          databaseId,
          i,
        ]);
      }
    });
    return true;
  }

  /**
   * Update a row's title and/or manual property values without touching its
   * document content. Property patches merge per key: an omitted, `null`, or
   * empty properties bag is a no-op; `undefined` values are ignored; and a
   * `null` value deletes that key. This deliberately differs from
   * {@link setPageProperties}, which stores `null` (readers currently treat
   * both forms as absent). Returns the projected row, or `null` if it does not
   * belong to the given database.
   */
  async updateRow(
    databaseId: string,
    rowId: string,
    patch: {name?: string | null; properties?: Record<string, unknown> | null},
  ): Promise<DatabaseRow | null> {
    // LGR-3: ledger row values (amounts, states, refs) change only through the
    // ledger API — the generic row-patch path is rejected at the store layer.
    await this.assertNotLedgerDatabase(databaseId);
    return this.pageWriteTx(async (tx) => {
      await this.assertDatabaseHostLiveTx(tx, databaseId);
      let properties: string | null = null;
      if (patch.properties != null) {
        // Serialize the read-merge-write on real Postgres. PGlite's outer
        // transaction mutex supplies the same exclusion in embedded mode.
        const current = await tx.query<Pick<PageRow, 'properties'>>(
          `SELECT properties FROM pages
           WHERE id = $1 AND database_id = $2 AND deleted_at IS NULL
           FOR UPDATE`,
          [rowId, databaseId],
        );
        if (current.length === 0) return null;

        const merged = {...parseJson<Record<string, unknown>>(current[0].properties, {})};
        for (const [key, value] of Object.entries(patch.properties)) {
          if (value === undefined) continue;
          if (value === null) delete merged[key];
          else merged[key] = value;
        }
        properties = JSON.stringify(merged);
      }

      const rows = await tx.query<PageRow>(
        `UPDATE pages
           SET name = CASE WHEN $3 THEN $4 ELSE name END,
               properties = COALESCE($5::jsonb, properties),
               updated_at = now()
         WHERE id = $1 AND database_id = $2 AND deleted_at IS NULL
         RETURNING id, rev, content_epoch, name, data, properties, created_at, updated_at`,
        [rowId, databaseId, patch.name !== undefined, patch.name ?? null, properties],
      );
      return rows.length > 0 ? rowFromPage(rows[0]) : null;
    });
  }

  /**
   * Link a row to others by a two-way property, and unlink it: at both ends, or at neither. Who
   * asks has to be able to change the row, and every row whose other end changes. A row that
   * they can't open is one that isn't there: it can't be linked to, and unlinking it leaves it
   * alone. Asked twice, the second time changes nothing.
   */
  async linkRows(databaseId: string, rowId: string, input: unknown, by: Principal): Promise<LinkedRows> {
    const links = readRowLinks(input);
    const id = plainId(rowId);
    const turn = async (tx: Db) => {
      await lockAccessTree(tx);
      await this.asOfNowTx(tx, by);
    };
    if (by.verifiedVia !== 'pat') {
      return this.pageWriteTx(async (tx) => {
        await turn(tx);
        return this.linkRowsTx(tx, databaseId, id, links, by);
      });
    }
    return this.withAgentEditLocks(async (tx) => {
      const {database, end} = await this.linkEndsTx(tx, databaseId, links.propertyId);
      const ids = linkedIds(links);
      const others = database && end ? await tx.query<{id: string}>(
        'SELECT id FROM pages WHERE id = ANY($1::uuid[]) AND database_id = $2 AND deleted_at IS NULL', [ids, end.databaseId]) : [];
      const pages = [id, ...others.map((row) => row.id)];
      return {pages, databases: database ? [...new Set([database.id, ...(end ? [end.databaseId] : [])])] : [], policy: pages};
    }, (store) => store.linkRowsTx(store.db, databaseId, id, links, by), false, turn);
  }

  /** The database, its two-way property, and where the other end of that is. */
  private async linkEndsTx(tx: Db, databaseId: string, propertyId: string): Promise<{database: StoredDatabase | null; end: LinkEnd | null}> {
    const q = new PageStore(tx);
    const database = await q.getDatabase(databaseId);
    const property = database?.schema.properties.find(({id}) => id === propertyId);
    if (property?.type === 'dependency' && property.syncedPropertyId) {
      const back = database!.schema.properties.find(({id, type}) => id === property.syncedPropertyId && type === 'dependency');
      return {database, end: {databaseId: database!.id, propertyId: back?.id ?? null}};
    }
    if (property?.type !== 'relation' || !property.reversePropertyId || !property.relationDatabaseId) return {database, end: null};
    const other = UUID_SHAPE.test(property.relationDatabaseId) ? await q.getDatabase(property.relationDatabaseId) : null;
    const back = other?.schema.properties.find(({id, type, relationDatabaseId}) => id === property.reversePropertyId && type === 'relation' && relationDatabaseId === database!.id);
    return {database, end: {databaseId: plainId(property.relationDatabaseId), propertyId: back?.id ?? null}};
  }

  /** Under {@link lockAccessTree} and {@link asOfNowTx}, so nobody's access changes meanwhile,
   *  and links take turns. */
  private async linkRowsTx(tx: Db, databaseId: string, rowId: string, {propertyId, add, remove}: ReadRowLinks, by: Principal): Promise<LinkedRows> {
    await this.assertDatabaseHostLiveTx(tx, databaseId);
    const {database, end} = await this.linkEndsTx(tx, databaseId, propertyId);
    // A database in the trash has no rows to link to, like one that isn't there.
    const there = !!end && UUID_SHAPE.test(end.databaseId) && await this.assertDatabaseHostLiveTx(tx, end.databaseId).then(() => true, (error: unknown) => {
      if (error instanceof PageTrashedError) return false;
      throw error;
    });
    // One order for everybody, and only then what they hold and who may change them.
    const rows = await tx.query<PageRow & {database_id: string}>(
      `SELECT id, rev, content_epoch, name, data, properties, created_at, updated_at, database_id FROM pages
       WHERE deleted_at IS NULL AND ((id = $1 AND database_id = $2) OR (id = ANY($3::uuid[]) AND database_id = $4))
       ORDER BY id FOR UPDATE`, [rowId, databaseId, there ? linkedIds({add, remove}) : [], there ? end.databaseId : databaseId]);
    const can = await this.accessCheck(tx, by, {nodes: await readAccessNodes(tx, rows.map(({id}) => id))});
    const own = rows.find(({id, database_id: within}) => id === rowId && within === plainId(databaseId));
    if (!own || !can(rowId).canRead) throw new HTTPException(404, {message: 'page not found'});
    if (!can(rowId).canWrite) throw new HTTPException(403, {message: 'you do not have write access to this page'});
    await this.assertNotManagedTx(tx, databaseId);
    if (!database || !end) throw new RowLinksError(400, 'not-two-way', 'this property has no other end');

    const open = new Map(rows.filter(({id, database_id: within}) => within === end.databaseId && can(id).canRead).map((row) => [row.id, row]));
    if (add.some((id) => !open.has(id))) throw new RowLinksError(404, 'row-not-found', 'a row to link to was not found');

    const values = new Map(rows.map(({id, properties}) => [id, {...parseJson<Record<string, unknown>>(properties, {})}]));
    const changed = new Set<string>();
    const change = (id: string, property: string, more: string[], less: string[]): void => {
      const had = values.get(id)![property];
      // A damaged value keeps the links that are in it.
      const list = (Array.isArray(had) ? had : [had]).filter((link): link is string => typeof link === 'string' && link !== '');
      const next = [...list.filter((link) => !less.includes(plainId(link))), ...more.filter((link) => !list.some((other) => plainId(other) === link))];
      if (next.length === list.length && next.every((link, i) => link === list[i])) return;
      values.get(id)![property] = next;
      changed.add(id);
    };
    change(rowId, propertyId, add, remove);
    if (end.propertyId) {
      for (const id of add) change(id, end.propertyId, [rowId], []);
      for (const id of remove) if (open.has(id)) change(id, end.propertyId, [], [rowId]);
    }
    const others = [...changed].filter((id) => id !== rowId);
    const refused = others.filter((id) => !can(id).canWrite).length;
    if (refused) throw new RowLinksError(403, 'rows-refused', 'you do not have write access to every row at the other end', refused);
    if (others.length) await this.assertNotManagedTx(tx, end.databaseId);
    if (by.verifiedVia === 'pat') await this.requireAgentEditSet(tx, [rowId, ...others]);

    const saved = new Map<string, DatabaseRow>();
    for (const {id} of rows) {
      if (!changed.has(id)) continue;
      const [row] = await tx.query<PageRow>(
        `UPDATE pages SET properties = $2::jsonb, updated_at = now() WHERE id = $1
         RETURNING id, rev, content_epoch, name, data, properties, created_at, updated_at`, [id, JSON.stringify(values.get(id))]);
      saved.set(id, rowFromPage(row));
    }
    return {
      row: saved.get(rowId) ?? rowFromPage(own), linked: others.map((id) => saved.get(id)!), changed: [...saved.keys()],
      databases: [...new Set(rows.filter(({id}) => changed.has(id)).map(({database_id: within}) => within))],
    };
  }

  private async assertNotManagedTx(tx: Db, databaseId: string): Promise<void> {
    const q = new PageStore(tx);
    await q.assertNotLedgerDatabase(databaseId);
    if (await q.isManagedDatabase(databaseId)) {
      throw new HTTPException(403, {message: 'this database is server-managed and cannot be edited via the API'});
    }
  }

  // ── Plugins (installed extensions) ───────────────────────────────────────────

  async listPlugins(): Promise<StoredPlugin[]> {
    const rows = await this.db.query<PluginRow>(
      'SELECT id, manifest, files, signature, enabled, installed_at FROM plugins ORDER BY installed_at',
    );
    return rows.map(pluginFromRow);
  }

  async getPlugin(id: string): Promise<StoredPlugin | null> {
    const rows = await this.db.query<PluginRow>(
      'SELECT id, manifest, files, signature, enabled, installed_at FROM plugins WHERE id = $1',
      [id],
    );
    return rows.length > 0 ? pluginFromRow(rows[0]) : null;
  }

  /**
   * Install or upgrade a plugin (idempotent on id). A fresh install lands
   * enabled; an update of an EXISTING plugin preserves the user's enabled
   * choice and the original `installed_at` (an upgrade is not a re-install,
   * and it must never force-enable a plugin the user turned off). A DOWNGRADE
   * — an incoming semver strictly below the installed one — is refused unless
   * `opts.allowDowngrade` is explicit; equal versions re-install freely (the
   * repair/re-sign path). Non-semver versions (legacy dev packages) are not
   * comparable and pass through.
   */
  async upsertPlugin(pkg: PluginPackage, opts: {allowDowngrade?: boolean} = {}): Promise<StoredPlugin> {
    if (!opts.allowDowngrade) {
      const existing = await this.getPlugin(pkg.manifest.id);
      const from = existing?.manifest.version;
      const to = pkg.manifest.version;
      if (existing && typeof from === 'string' && isSemver(from) && isSemver(to) && compareSemver(to, from) < 0) {
        throw new PluginDowngradeError(pkg.manifest.id, from, to);
      }
    }
    const rows = await this.db.query<PluginRow>(
      `INSERT INTO plugins (id, manifest, files, signature, enabled)
       VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, TRUE)
       ON CONFLICT (id) DO UPDATE
         SET manifest = EXCLUDED.manifest,
             files = EXCLUDED.files,
             signature = EXCLUDED.signature
       RETURNING id, manifest, files, signature, enabled, installed_at`,
      [pkg.manifest.id, JSON.stringify(pkg.manifest), JSON.stringify(pkg.files), pkg.signature ? JSON.stringify(pkg.signature) : null],
    );
    return pluginFromRow(rows[0]);
  }

  async setPluginEnabled(id: string, enabled: boolean): Promise<StoredPlugin | null> {
    const rows = await this.db.query<PluginRow>(
      `UPDATE plugins SET enabled = $2 WHERE id = $1
       RETURNING id, manifest, files, signature, enabled, installed_at`,
      [id, enabled],
    );
    return rows.length > 0 ? pluginFromRow(rows[0]) : null;
  }

  async removePlugin(id: string): Promise<boolean> {
    const rows = await this.db.query<{id: string}>('DELETE FROM plugins WHERE id = $1 RETURNING id', [id]);
    return rows.length > 0;
  }

  // ── Other computers that connect directly ────────────────────────────────────

  private deviceStore: Devices | null = null;
  get devices(): Devices {
    return this.deviceStore ??= new Devices(this.db, (db) => new PageStore(db).getInstanceConfig(), () => this.bumpAccess());
  }

  /** The store for what somebody changes. What a device changes is stored only if the device is
   *  still there once the rest is done, and it can't be removed before that is stored. */
  as(by: Principal): PageStore {
    if (by.verifiedVia !== 'device') return this;
    return new PageStore(endingWith(this.db, (tx) => this.devices.hold(tx, by)), this.sharedState, this.agentRetryOwned, this.requireJsonRevision);
  }

  // ── New pages, rows and databases that wait for a person ─────────────────────

  private proposalStore: Proposals | null = null;
  get proposals(): Proposals {
    this.proposalStore ??= new Proposals({
      db: this.db,
      write: (run) => this.pageWriteTx(run),
      live: (tx, pageId) => this.assertPageLiveTx(tx, pageId),
      decide: async (tx, who, pageId) => {
        const nodes = await readAccessNodes(tx, [pageId]);
        return nodes.has(pageId) ? (await this.accessCheck(tx, who, {nodes}))(pageId) : null;
      },
      mayAdd: async (tx, who) => (await new PageStore(tx).decideCreateAccess(who)).canWrite,
      database: (tx, pageId) => new PageStore(tx).getDatabaseByPage(pageId),
      managed: (tx, databaseId) => new PageStore(tx).isManagedDatabase(databaseId),
      plugins: async (tx) => new Set((await new PageStore(tx).listPlugins()).map(({manifest}) => manifest.id)),
      address: async (tx) => (await new PageStore(tx).getInstanceConfig()).audience,
      place: (tx, up, row) => this.proposedPlace(tx, up, row),
      openable: async (tx, who, ids) => {
        const nodes = await readAccessNodes(tx, ids);
        const can = await this.accessCheck(tx, who, {nodes});
        const trashed = (id: string | null, seen = new Set<string>()): boolean => {
          const node = id && !seen.has(id) ? nodes.get(id) : null;
          return !!node && (node.trashed || trashed(node.up, seen.add(node.id)));
        };
        return new Map(ids.filter((id) => nodes.has(id) && !trashed(id) && can(id).canRead).map((id) => [id, nodes.get(id)!.name ?? '']));
      },
      comments: async (tx, pageId) => {
        const rows = await tx.query<CommentRowRecord & {proposal_id: string}>(`SELECT ${COMMENT_COLS}, proposal_id FROM comments WHERE page_id = $1 AND proposal_id IS NOT NULL ORDER BY created_at ASC`, [pageId]);
        const found = new Map<string, StoredComment[]>();
        const member = await new PageStore(tx).membersAmong(pageId, rows.map(accountOf));
        for (const row of rows) found.set(row.proposal_id, [...(found.get(row.proposal_id) ?? []), commentFromRow(row, member)]);
        return found;
      },
      make: (tx, page, by) => this.makeProposedTx(tx, page, by),
    });
    return this.proposalStore;
  }

  /** Who could open something new under a page: never more people than the members. */
  private async proposedPlace(tx: Db, up: string, row: boolean): Promise<Place> {
    const [nodes, library] = [await readAccessNodes(tx, [up]), await this.libraryVisibility(tx)];
    const open = ({visibility, grants}: PageAccess) => opensToVisitors(visibility) || grants.length > 0;
    const around = accessAt(nodes, {id: 'new', up, row}, library);
    const {visibility} = accessAt(nodes, {id: 'new', up, row, ownAccess: !row}, library);
    // A row can't be kept out of its database, so beside others it is closed instead.
    const closed = visibility === 'restricted' || opensToVisitors(visibility) || (row && open(around));
    return {opensTo: closed ? 'invited' : 'members', shared: open(around) || open(foldAccess(nodes, library)(up)!), openLibrary: opensToVisitors(library)};
  }

  /**
   * Make a page, row or database that somebody accepted, for the people its card names: a page
   * is kept out of what is shared around it, and what only invited people can open is set to
   * that itself, so that it stays so whatever is opened around it later. Whoever accepted it
   * is one of them.
   */
  private async makeProposedTx(tx: Db, {id, kind, pageId, name, blocks, values, columns, database, author}: ProposedPage, by: Principal): Promise<StoredPage> {
    const {opensTo, openLibrary} = await this.proposedPlace(tx, pageId, kind === 'row');
    const data = {...emptyPageSnapshot(), ...(kind === 'database' ? {} : {editor: 'blocks' as const, blockdoc: {blocks}})};
    if (kind === 'row') {
      if (!database) throw new HTTPException(409, {message: 'That page hosts no database.'});
      await this.createRowTx(tx, id, database.id, {name: name || null, properties: values, data, restrictIfPublic: true}, undefined, author);
    } else {
      await this.upsertPageTx(tx, id, {id, name, data, parentId: pageId, ownAccess: true}, undefined, new Map(snapshotBlocks(data).map((block) => [block.id, author])));
      if (kind === 'database') await this.insertDatabaseTx(tx, randomUUID(), {pageId: id, name, schema: proposedSchema(columns ?? [])});
    }
    const own: PageVisibility | null = opensTo === 'invited' ? 'restricted' : openLibrary && kind !== 'row' ? 'members' : null;
    if (own) await tx.query('UPDATE pages SET visibility = $2 WHERE id = $1', [id, own]);
    await this.keepWithMakerTx(tx, id, by);
    const [made] = await tx.query<PageRow>(`SELECT ${PAGE_COLUMNS} FROM ${PAGE_FROM} WHERE p.id = $1`, [id]);
    return pageFromRow(made);
  }

  // ── Suggestions + comments (the review layer) ────────────────────────────────

  /** A page's suggestions, newest first. Optionally filtered by status. An open one that
   *  doesn't fit the page is left out: nobody can accept it. */
  async listSuggestions(pageId: string, status?: SuggestionStatus): Promise<StoredSuggestion[]> {
    const rows = status
      ? await this.db.query<SuggestionRow>(
        `SELECT ${SUGGESTION_COLS} FROM suggestions WHERE page_id = $1 AND status = $2 ORDER BY created_at DESC`,
        [pageId, status],
      )
      : await this.db.query<SuggestionRow>(
        `SELECT ${SUGGESTION_COLS} FROM suggestions WHERE page_id = $1 ORDER BY created_at DESC`,
        [pageId],
      );
    const member = await this.membersAmong(pageId, rows.flatMap((row) => [accountOf(row), askerFrom(row)]));
    const all = rows.map((row) => suggestionFromRow(row, member));
    const open = all.filter((s) => s.status === 'open');
    if (open.length === 0) return all;
    const places = async (sql: string, key: 'databaseId' | 'rowId'): Promise<Map<string, string | null>> => {
      const ids = [...new Set(open.flatMap(({payload}) => { const id = payload?.[key]; return (typeof id === 'string' && canonicalId(id)) || []; }))];
      return new Map(ids.length ? (await this.db.query<{id: string; place: string | null}>(sql, [ids])).map(({id, place}) => [id, place]) : []);
    };
    const databases = await places('SELECT id, page_id AS place FROM databases WHERE id = ANY($1::uuid[])', 'databaseId');
    const tableRows = await places('SELECT id, database_id AS place FROM pages WHERE id = ANY($1::uuid[])', 'rowId');
    const fits = new Set<string>();
    for (const s of open) {
      if (await suggestionFit(pageId, s.payload ?? {}, {
        databasePage: async (id) => databases.get(canonicalId(id) ?? ''), rowDatabase: async (id) => tableRows.get(canonicalId(id) ?? ''),
      }) === 'fits') fits.add(s.id);
    }
    return all.filter((s) => s.status !== 'open' || fits.has(s.id));
  }

  /** Whether somebody may see a suggestion on a page. One about a row is only for those who
   *  find that row in the database. */
  async canSeeSuggestion(principal: Principal, suggestion: Pick<StoredSuggestion, 'payload' | 'pageId'>, base?: AccessBase): Promise<boolean> {
    const b = base ?? (await this.accessBase(principal));
    if (!(await this.canSeeReview(principal, suggestion.pageId, b))) return false;
    const row = suggestedRow(suggestion.payload);
    if (row === null) return true;
    if (await this.canListUnlisted(principal, b)) return true;
    return row !== 'unknown' && this.canListPage(principal, row.id, b);
  }

  /** {@link listSuggestions}, as this reader sees them. */
  async listSuggestionsFor(principal: Principal, pageId: string, status?: SuggestionStatus): Promise<StoredSuggestion[]> {
    const base = await this.accessBase(principal);
    if (!(await this.canSeeReview(principal, pageId, base))) return [];
    const seen: StoredSuggestion[] = [];
    for (const suggestion of await this.listSuggestions(pageId, status)) {
      if (await this.canSeeSuggestion(principal, suggestion, base)) seen.push(suggestion);
    }
    return seen;
  }

  /** {@link listComments}, without those on a suggestion that the reader doesn't see. */
  async listCommentsFor(principal: Principal, pageId: string): Promise<StoredComment[]> {
    if (!(await this.canSeeReview(principal, pageId))) return [];
    const comments = await this.listComments(pageId);
    if (!comments.some((comment) => comment.suggestionId)) return comments;
    const suggestions = new Set((await this.listSuggestionsFor(principal, pageId)).map(({id}) => id));
    const hidden = new Set<string>();
    return comments.filter(({id, suggestionId, parentId}) => {
      if ((!suggestionId || suggestions.has(suggestionId)) && !(parentId && hidden.has(parentId))) return true;
      hidden.add(id);
      return false;
    });
  }

  async getSuggestion(id: string): Promise<StoredSuggestion | null> {
    const rows = await this.db.query<SuggestionRow>(
      `SELECT ${SUGGESTION_COLS} FROM suggestions WHERE id = $1`,
      [id],
    );
    return rows.length > 0 ? suggestionFromRow(rows[0]) : null;
  }

  /** A suggestion changes the page it is filed under, and nothing else. */
  private async assertSuggestionFitsTx(tx: Db, input: SuggestionInput): Promise<void> {
    const one = async (sql: string, id: string) => {
      const known = canonicalId(id);
      return known && (await tx.query<{id: string | null}>(sql, [known]))[0]?.id;
    };
    const fit = await suggestionFit(input.pageId, input.payload ?? {}, {
      databasePage: (id) => one('SELECT page_id AS id FROM databases WHERE id = $1', id),
      rowDatabase: (id) => one('SELECT database_id AS id FROM pages WHERE id = $1', id),
    });
    if (fit === 'malformed') throw new HTTPException(400, {message: 'This suggestion does not say what it changes in a way that can be read'});
    if (fit === 'elsewhere') throw notOnThisPage();
  }

  /** `askedBy` is for the assistant, which is nobody itself: whoever asked it. */
  async createSuggestion(input: SuggestionInput, author?: Principal, askedBy?: Principal): Promise<StoredSuggestion> {
    // Text would be read back as the object it spells, past every check made on it here.
    if (input.payload != null && (typeof input.payload !== 'object' || Array.isArray(input.payload))) {
      throw new HTTPException(400, {message: 'A suggestion\'s payload must be an object'});
    }
    // A new page waits as a proposal, where the library says what would be made.
    if (asksForNewDatabase(input.payload)) throw new HTTPException(400, {message: 'Propose a new database instead of suggesting it'});
    // Accepting this one changes who can see a page, so its card must say exactly that.
    // Nothing of it is left to whoever proposes it.
    if (input.payload?.applyKind === 'show_row') {
      input = {...input, kind: 'page-op', target: {}, payload: {applyKind: 'show_row'},
        before: 'Only the owner can see this row', after: 'Everyone who can see the database can see this row'};
    }
    const by = reviewAuthor(author, input);
    const emailKey = author ? await emailKeyFor(author) : null;
    const asker = askedBy ? askerOf(askedBy, await emailKeyFor(askedBy)) : null;
    // A row that its author can't read is, to them, not there.
    const row = author && suggestedRow(input.payload);
    if (row && row !== 'unknown' && !(await this.canReadPage(author, row.id))) throw notOnThisPage();
    return this.pageWriteTx(async (tx) => {
      await this.assertPageThereTx(tx, input.pageId);
      const id = input.id ?? randomUUID();
      await this.assertSuggestionFitsTx(tx, input);
      if (author?.verifiedVia === 'pat') await this.refuseWebSourceChange(tx, input);
      const rows = await tx.query<SuggestionRow>(
        `INSERT INTO suggestions
           (id, page_id, author_kind, author_name, kind, target, before_text, after_text, status, payload,
            author_subject, author_issuer, author_verified, author_email_key, asked_by, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 'open', $9::jsonb, $10, $11, $12, $13, $14::jsonb, now())
         ON CONFLICT (id) DO NOTHING
         RETURNING ${SUGGESTION_COLS}`,
        [
          id,
          input.pageId,
          by.authorKind,
          by.authorName,
          input.kind,
          JSON.stringify(input.target ?? {}),
          input.before ?? '',
          input.after ?? '',
          JSON.stringify(input.payload ?? {}),
          author?.subject ?? null,
          author?.issuer ?? null,
          author?.verifiedVia ?? null,
          emailKey,
          asker ? JSON.stringify(asker) : null,
        ],
      );
      // Sent again, because the answer got lost: it is the same one, whatever became of it since.
      const [sent] = rows.length ? rows : await tx.query<SuggestionRow>(
        `SELECT ${SUGGESTION_COLS} FROM suggestions
         WHERE id = $1 AND page_id = $2 AND kind = $3 AND target = $4::jsonb AND before_text = $5 AND after_text = $6 AND payload = $7::jsonb
           AND author_subject IS NOT DISTINCT FROM $8 AND author_issuer IS NOT DISTINCT FROM $9 AND author_verified IS NOT DISTINCT FROM $10`,
        [
          id, input.pageId, input.kind, JSON.stringify(input.target ?? {}), input.before ?? '', input.after ?? '', JSON.stringify(input.payload ?? {}),
          author?.subject ?? null, author?.issuer ?? null, author?.verifiedVia ?? null,
        ],
      );
      if (!sent) throw new HTTPException(409, {message: 'a conflicting record already exists'});
      return suggestionFromRow(sent);
    });
  }

  /** Whether a page has a block that says which web page it was saved from. */
  async hasWebSource(pageId: string): Promise<boolean> {
    const [row] = await this.db.query<{data: PageSnapshot | string | null}>('SELECT data FROM pages WHERE id = $1', [pageId]);
    return !!row && webSourceNote(parseSnapshot(row.data)) !== '';
  }

  /** An agent may not even propose a change to that block. */
  private async refuseWebSourceChange(tx: Db, {pageId, target, payload}: SuggestionInput): Promise<void> {
    const change = (payload ?? {}) as BlockChange;
    const blocks = [change.blockId, target?.blockId].filter((id) => id != null);
    if (blocks.length === 0 && change.parentId == null) return;
    const [page] = await tx.query<{data: PageSnapshot | string | null}>('SELECT data FROM pages WHERE id = $1', [pageId]);
    for (const blockId of [...blocks, undefined]) {
      const locked = webSourceRefusal(parseSnapshot(page.data), {...change, blockId});
      if (locked) throw new HTTPException(403, {message: locked});
    }
  }

  async updateSuggestion(id: string, patch: SuggestionUpdate): Promise<StoredSuggestion | null> {
    return this.pageWriteTx(async (tx) => {
      const parent = await tx.query<{page_id: string}>('SELECT page_id FROM suggestions WHERE id = $1', [id]);
      if (parent[0]) await this.assertPageLiveTx(tx, parent[0].page_id);
      const rows = await tx.query<SuggestionRow>(
        `UPDATE suggestions
           SET status = COALESCE($2, status),
               updated_at = now()
         WHERE id = $1
         RETURNING ${SUGGESTION_COLS}`,
        [id, patch.status === undefined ? null : patch.status],
      );
      return rows.length > 0 ? suggestionFromRow(rows[0]) : null;
    });
  }

  async deleteSuggestion(id: string): Promise<boolean> {
    return this.pageWriteTx(async (tx) => {
      const parent = await tx.query<{page_id: string}>('SELECT page_id FROM suggestions WHERE id = $1', [id]);
      if (parent[0]) await this.assertPageLiveTx(tx, parent[0].page_id);
      const rows = await tx.query('DELETE FROM suggestions WHERE id = $1 RETURNING id', [id]);
      return rows.length > 0;
    });
  }

  /** A page's comments, oldest first (a thread reads top-to-bottom). Those about a proposal
   *  come with it, to the people who can read it. */
  async listComments(pageId: string): Promise<StoredComment[]> {
    const rows = await this.db.query<CommentRowRecord>(
      `SELECT ${COMMENT_COLS} FROM comments WHERE page_id = $1 AND proposal_id IS NULL ORDER BY created_at ASC`,
      [pageId],
    );
    const member = await this.membersAmong(pageId, rows.map(accountOf));
    return rows.map((row) => commentFromRow(row, member));
  }

  async createComment(input: CommentInput, author?: Principal): Promise<StoredComment> {
    const by = reviewAuthor(author, input);
    const emailKey = author ? await emailKeyFor(author) : null;
    return this.pageWriteTx(async (tx) => {
      await this.assertPageThereTx(tx, input.pageId);
      const id = input.id ?? randomUUID();
      const rows = await tx.query<CommentRowRecord>(
        `INSERT INTO comments
           (id, page_id, suggestion_id, block_id, parent_id, author_name, body,
            author_subject, author_issuer, author_verified, author_email_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
         ON CONFLICT (id) DO NOTHING
         RETURNING ${COMMENT_COLS}`,
        [
          id,
          input.pageId,
          input.suggestionId ?? null,
          input.blockId ?? null,
          input.parentId ?? null,
          by.authorName,
          JSON.stringify(input.body ?? []),
          author?.subject ?? null,
          author?.issuer ?? null,
          author?.verifiedVia ?? null,
          emailKey,
        ],
      );
      // Sent again, because the answer got lost. From anybody else, or with another text, it isn't.
      const [sent] = rows.length ? rows : await tx.query<CommentRowRecord>(
        `SELECT ${COMMENT_COLS} FROM comments
         WHERE id = $1 AND page_id = $2 AND suggestion_id IS NOT DISTINCT FROM $3 AND block_id IS NOT DISTINCT FROM $4
           AND parent_id IS NOT DISTINCT FROM $5 AND body = $6::jsonb
           AND author_subject IS NOT DISTINCT FROM $7 AND author_issuer IS NOT DISTINCT FROM $8 AND author_verified IS NOT DISTINCT FROM $9`,
        [
          id, input.pageId, input.suggestionId ?? null, input.blockId ?? null, input.parentId ?? null, JSON.stringify(input.body ?? []),
          author?.subject ?? null, author?.issuer ?? null, author?.verifiedVia ?? null,
        ],
      );
      if (!sent) throw new HTTPException(409, {message: 'a conflicting record already exists'});
      return commentFromRow(sent);
    });
  }

  /** Fetch a single comment by id (for access gating on its parent page). */
  async getComment(id: string): Promise<StoredComment | null> {
    const rows = await this.db.query<CommentRowRecord>(
      `SELECT ${COMMENT_COLS} FROM comments WHERE id = $1`,
      [id],
    );
    return rows.length > 0 ? commentFromRow(rows[0]) : null;
  }

  async deleteComment(id: string): Promise<boolean> {
    return this.pageWriteTx(async (tx) => {
      const parent = await tx.query<{page_id: string}>('SELECT page_id FROM comments WHERE id = $1', [id]);
      if (parent[0]) await this.assertPageLiveTx(tx, parent[0].page_id);
      const rows = await tx.query('DELETE FROM comments WHERE id = $1 RETURNING id', [id]);
      return rows.length > 0;
    });
  }

  // ── Multi-user: change provenance + instance policy (OB-165) ──────────────────

  /**
   * Append one change to the durable edit log, attributed to a verified
   * {@link Principal}. The author is always taken from the server-resolved
   * principal — never a client-sent field — so authorship can't be forged. The
   * newest row for a page is its "last edited by". Best-effort: callers log
   * after the mutation commits, so a lost log row never costs data.
   */
  async logEdit(entry: {pageId: string | null; author: Principal; kind: string; summary?: string}): Promise<void> {
    await this.logEditOn(this.db, entry);
  }

  /** Append one edit-log row on a caller-supplied {@link Db} — the store's
   *  connection (best-effort, post-commit) or an open transaction (e.g. import
   *  attribution, where it must commit atomically with the pages). */
  private async logEditOn(
    db: Db,
    entry: {pageId: string | null; author: Principal; kind: string; summary?: string},
  ): Promise<void> {
    const a = entry.author;
    await db.query(
      `INSERT INTO edit_log
         (id, page_id, author_subject, author_issuer, author_name, verified_via, kind, assertion_kid, assertion_jti, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        randomUUID(),
        entry.pageId,
        a.subject,
        a.issuer ?? '',
        a.name ?? '',
        a.verifiedVia,
        entry.kind,
        a.assertion?.kid ?? null,
        a.assertion?.jti ?? null,
        entry.summary ?? '',
      ],
    );
  }

  /**
   * Prune edit-log entries older than `retentionMs` (a periodic job, like the
   * trash sweep). The log gains a row per mutation and PGlite has no autovacuum,
   * so an unbounded log bloats the embedded heap (the OB-164 class of problem) —
   * this bounds it. `retentionMs <= 0` keeps the log forever (no-op). Returns the
   * number of entries pruned.
   */
  async purgeOldEdits(retentionMs: number): Promise<number> {
    if (!(retentionMs > 0)) return 0;
    const rows = await this.db.query<{id: string}>(
      `DELETE FROM edit_log
       WHERE created_at <= now() - ($1::bigint * interval '1 millisecond')
       RETURNING id`,
      [Math.trunc(retentionMs)],
    );
    return rows.length;
  }

  /**
   * Prune the idempotency ledgers (`import_log`, `write_keys`, and the CWD-5
   * response ledger) older than `retentionMs`. For captured responses the clock
   * starts at completion and replay never extends it. `<= 0` keeps every ledger
   * forever. Returns the number of rows pruned across all three tables.
   */
  async purgeOldIdempotencyKeys(retentionMs: number, signal?: AbortSignal): Promise<number> {
    if (!(retentionMs > 0)) return 0;
    const ms = Math.trunc(retentionMs);
    const imports = await this.db.query<{key: string}>(
      `DELETE FROM import_log
       WHERE created_at <= now() - ($1::bigint * interval '1 millisecond') RETURNING key`,
      [ms],
    );
    if (signal?.aborted) return imports.length;
    const writes = await this.db.query<{page_id: string}>(
      `DELETE FROM write_keys
       WHERE created_at <= now() - ($1::bigint * interval '1 millisecond') RETURNING page_id`,
      [ms],
    );
    if (signal?.aborted) return imports.length + writes.length;
    const responses = await this.db.query<{idempotency_key: string}>(
      `DELETE FROM idempotency_responses
       WHERE completed_at <= now() - ($1::bigint * interval '1 millisecond')
       RETURNING idempotency_key`,
      [ms],
    );
    return imports.length + writes.length + responses.length;
  }

  /** Read the edit log — a single page's history, or the whole instance's,
   *  newest first. `without` leaves out that there are such things: they don't edit the page. */
  async listEdits(pageId?: string, limit = 100, without: ReadonlyArray<'comment' | 'suggestion' | 'proposal'> = []): Promise<StoredEdit[]> {
    const cap = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const rows = pageId
      ? await this.db.query<EditRow>(
        `SELECT ${EDIT_COLS} FROM edit_log WHERE page_id = $1 AND split_part(kind, '.', 1) <> ALL($3::text[]) ORDER BY created_at DESC LIMIT $2`,
        [pageId, cap, without],
      )
      : await this.db.query<EditRow>(
        `SELECT ${EDIT_COLS} FROM edit_log ORDER BY created_at DESC LIMIT $1`,
        [cap],
      );
    return rows.map(editFromRow);
  }

  // ── Page version history (PVH-1, OB-26) ──────────────────────────────────────
  //
  // Read-side of the snapshot-on-save history captured in `upsertPageTx`. The
  // capture (schema + coalescing) is the PVH-1 foundation; the routes/SDK (PVH-3),
  // retention (PVH-2), and restore/UI (PVH-4+) build on these helpers.

  /** Resolve the previewed id only after locking its page, in the same
   * transaction as restore. Retired rolling ids cannot restore different bytes. */
  async restorePageVersion(pageId:string, versionId:string, author?:Principal):Promise<StoredPage|null> {
    await this.assertNotLedgerPage(pageId);
    return this.pageWriteTx(async tx=>{
      await this.assertRowHostLiveTx(tx,pageId);
      const pages=await tx.query<{name:string|null}>('SELECT name FROM pages WHERE id=$1 AND deleted_at IS NULL FOR NO KEY UPDATE',[pageId]);
      if(!pages.length)return null;
      const versions=await tx.query<{data:PageSnapshot|string}>('SELECT data FROM page_versions WHERE id=$1 AND page_id=$2 FOR SHARE',[versionId,pageId]);
      if(!versions.length)return null;
      return this.upsertPageTx(tx,pageId,{id:pageId,name:pages[0].name,data:parseSnapshot(versions[0].data)},author,undefined,'force',undefined,true);
    });
  }

  /** List a page's captured versions, newest first (metadata only — no snapshot
   *  payload, so a history list stays cheap). `editor: false` is for a reader who can't
   *  edit the page: a version kept for text that the page doesn't show is left out. */
  async listPageVersions(pageId: string, limit = 100, editor = true): Promise<PageVersionMeta[]> {
    const cap = Math.max(1, Math.min(1000, Math.trunc(limit)));
    const rows = await this.db.query<PageVersionRow>(
      `SELECT id, page_id, author_subject, author_issuer, author_name, author_verified, created_at
       FROM page_versions WHERE page_id = $1 ${editor ? '' : HIDE_KEPT} ORDER BY created_at DESC LIMIT $2`,
      [pageId, cap],
    );
    return rows.map(pageVersionMetaFromRow);
  }

  /** Read one captured version WITH its snapshot payload (the state to roll back
   *  to), or `null` when it doesn't exist / isn't that page's. `editor` as in the list. */
  async getPageVersion(pageId: string, versionId: string, editor = true): Promise<StoredPageVersion | null> {
    const rows = await this.db.query<PageVersionRow>(
      `SELECT id, page_id, data, author_subject, author_issuer, author_name, author_verified, created_at
       FROM page_versions WHERE id = $1 AND page_id = $2 ${editor ? '' : HIDE_KEPT}`,
      [versionId, pageId],
    );
    return rows.length > 0 ? pageVersionFromRow(rows[0]) : null;
  }

  /**
   * PVH-2: bound each page's captured version history, run by the periodic cleanup
   * sweep (never on the save path — a per-save delete would only add write-amp to
   * the autovacuum-less embedded store, OB-164). Per page, a version is pruned when
   * it is BOTH past the keep-min floor AND (beyond the newest {@link PAGE_VERSION_KEEP}
   * OR older than `maxAgeMs`):
   *   • keep-N — anything ranked past the newest N is dropped, even if recent.
   *   • max-age — anything older than `maxAgeMs` is dropped…
   *   • …EXCEPT the newest {@link PAGE_VERSION_KEEP_MIN} are always retained, so a
   *     page whose whole history predates the age cutoff keeps a short rollback trail
   *     instead of losing it entirely.
   * A page inside both limits is untouched. `maxAgeMs <= 0` disables the age cut
   * (keep-N still applies); `keep <= 0` is treated as the floor. One set-based
   * DELETE over a `ROW_NUMBER()` window — no per-row loop. Returns rows pruned.
   *
   * A version kept for its older text ({@link losesOlderText}) stays until somebody has had
   * that text put back into the page, or has said that it isn't needed, and for 30 days more.
   * If they undo that, it stays for good again. Its date is only ever moved later.
   */
  async prunePageVersions(
    keep = PAGE_VERSION_KEEP,
    maxAgeMs = PAGE_VERSION_MAX_AGE_MS,
  ): Promise<number> {
    const keepMin = PAGE_VERSION_KEEP_MIN;
    const keepN = Math.max(keepMin, Math.trunc(keep) > 0 ? Math.trunc(keep) : keepMin);
    const ageMs = maxAgeMs > 0 ? Math.trunc(maxAgeMs) : 0;
    // Prefer eviction only for surplus automatic captures superseded inside
    // their own window. The newest capture of each window ranks ordinarily.
    // Rank each page's versions newest-first, then delete those beyond the floor
    // that also breach keep-N or (when enabled) max-age. The floor (`rn > $2`)
    // guards the age branch so the newest few survive even if all are old; the
    // keep-N branch (`rn > $1`) drops surplus recent rows regardless of age.
    const doomed = `(protected_until IS NULL OR protected_until <= now()) AND id IN (
      SELECT id FROM (
        SELECT id,
               created_at,
               ROW_NUMBER() OVER (PARTITION BY page_id ORDER BY
                 CASE WHEN v.capture_class=1 AND v.protected_until<=now()
                   AND EXISTS (
                     SELECT 1 FROM page_versions newer
                     WHERE newer.page_id=v.page_id AND newer.capture_class=1
                       AND (newer.created_at,newer.id)>(v.created_at,v.id)
                       AND newer.created_at<=v.protected_until
                   ) THEN 1 ELSE 0 END, created_at DESC) AS rn
        FROM page_versions v
      ) ranked
      WHERE rn > $2
        AND (
          rn > $1
          OR ($3::bigint > 0
              AND created_at <= now() - ($3::bigint * interval '1 millisecond'))
        )
    )`;
    const limits = [keepN, keepMin, ageMs];
    const spared = await this.protectOlderText(doomed, limits);
    const rows = await this.db.query<{id: string}>(`DELETE FROM page_versions WHERE ${doomed} AND id <> ALL($4::uuid[]) RETURNING id`, [...limits, spared]);
    return rows.length;
  }

  /** Protects, among the versions about to go, each that alone holds a page's older text: the
   *  page lost it before its saves began to protect the version themselves. Each protected
   *  one stays for good, or for a time once somebody has decided about the text.
   *  Returns each version that can't be judged, because it or what replaced it can't be read. */
  private async protectOlderText(doomed: string, limits: number[]): Promise<string[]> {
    const decisions = new Map<string, number | null>();
    const decided = async (pageId: string): Promise<number | null> => {
      if (!decisions.has(pageId)) {
        const [page] = await this.db.query<{data: PageSnapshot | string}>('SELECT data FROM pages WHERE id = $1', [pageId]);
        decisions.set(pageId, page ? olderTextDecided(page.data) : null);
      }
      return decisions.get(pageId)!;
    };
    /** The time runs from the first clean-up that sees the decision, or from a newer decision. */
    const keep = async (id: string, pageId: string): Promise<void> => {
      const at = await decided(pageId);
      if (at === null) await this.db.query('UPDATE page_versions SET protected_until = \'infinity\' WHERE id = $1 AND protected_until IS DISTINCT FROM \'infinity\'', [id]);
      else {
        await this.db.query(`UPDATE page_versions SET protected_until = CASE WHEN ${KEPT} AND protected_until < 'infinity' THEN $2::timestamptz ELSE now() END + ${KEPT_AFTER_DECISION}
          WHERE id = $1 AND (protected_until IS NULL OR NOT ${KEPT} OR protected_until = 'infinity' OR protected_until < $2::timestamptz + ${KEPT_AFTER_DECISION})`, [id, new Date(at).toISOString()]);
      }
    };
    for (const {id, page_id: pageId} of await this.db.query<{id: string; page_id: string}>(`SELECT id, page_id FROM page_versions WHERE ${KEPT}`)) await keep(id, pageId);
    const candidates = await this.db.query<{id: string; page_id: string}>(
      `SELECT id, page_id FROM page_versions WHERE ${doomed}
         AND jsonb_path_exists(data, '$.editorjs.blocks[0]')
         AND NOT EXISTS (SELECT 1 FROM jsonb_path_query(data, '$.editorjs.blocks[*].id') old
           JOIN jsonb_path_query(data, '$.blockdoc.blocks[*].id') own ON own = old)
         AND page_id NOT IN (SELECT page_id FROM page_versions WHERE ${KEPT})
       ORDER BY page_id, created_at DESC, id DESC`, limits);
    const done = new Set<string>();
    const unread: string[] = [];
    for (const {id, page_id: pageId} of candidates) {
      if (done.has(pageId)) continue;
      // The version, then what replaced it: the next one, or the page as it is.
      const [before, after] = await this.db.query<{data: PageSnapshot | string}>(
        `SELECT data FROM (
           SELECT data, 0 AS page, created_at, id FROM page_versions WHERE page_id = $1
             AND (created_at, id) >= (SELECT created_at, id FROM page_versions WHERE id = $2)
           UNION ALL SELECT data, 1, now(), id FROM pages WHERE id = $1
         ) states ORDER BY page, created_at, id LIMIT 2`, [pageId, id]);
      let loses: boolean | null = null;
      try { loses = !!after && losesOlderText(parseSnapshot(before.data), parseSnapshot(after.data)); }
      catch { /* not a page at all: this one can't be judged, and the others still are */ }
      if (loses === null) unread.push(id);
      if (!loses) continue;
      await keep(id, pageId);
      done.add(pageId);
    }
    return unread;
  }

  // ── Generic settings key/value ───────────────────────────────────────────────
  //
  // Small JSON blobs keyed by name in the `settings` table (the same table the AI
  // config, instance policy, and backups config use). Used by subsystems that need
  // a bit of durable state without their own table — e.g. the AI usage-attribution
  // log (its managed database id + the admin pricing override).

  /** Read a JSON settings value by key, or `null` when unset. */
  async getSetting<T>(key: string): Promise<T | null> {
    const rows = await this.db.query<{value: T | string}>('SELECT value FROM settings WHERE key = $1', [key]);
    if (rows.length === 0) return null;
    return parseJson<T | null>(rows[0].value, null);
  }

  /** Upsert a JSON settings value by key. */
  async setSetting(key: string, value: unknown): Promise<void> {
    await this.db.query(
      `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, JSON.stringify(value)],
    );
    // Writing the ledger's id record must arm/refresh the store-level ledger
    // write-guards immediately (LGR-3) — drop the cached ids so the next guard
    // check re-reads them.
    if (key === LEDGER_DB_SETTING_KEY) this.sharedState.ledgerIdsCache = undefined;
  }

  // ── Agent Personal-Access-Tokens (AGENT-6) ───────────────────────────────────

  /**
   * Insert a minted agent token. The plaintext is NEVER stored — only its SHA-256
   * `tokenHash` (UNIQUE) + a non-secret `preview`. `subject`/`issuer` are the
   * MINTER's own verified identity (bound by the route, never client-chosen). Returns
   * the redacted {@link AgentTokenMeta} (no secret).
   */
  async createAgentToken(input: {
    name: string;
    tokenHash: string;
    preview: string;
    subject: string;
    issuer: string;
    scope: AgentTokenScope;
    createdBy: string;
    expiresAt: Date | null;
    /** L7 remote opt-in (AGENT-7). Default false; a remote token is minted only on a
     *  remote-enabled instance (the route enforces that). */
    remoteOk?: boolean;
  }): Promise<AgentTokenMeta> {
    const rows = await this.db.query<AgentTokenDbRow>(
      `INSERT INTO agent_tokens (id, name, token_hash, preview, subject, issuer, scope, created_by, expires_at, remote_ok)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING ${AGENT_TOKEN_COLS}`,
      [randomUUID(), input.name, input.tokenHash, input.preview, input.subject, input.issuer, input.scope, input.createdBy, input.expiresAt, input.remoteOk === true],
    );
    return agentTokenMetaFromRow(rows[0]);
  }

  /** Count LIVE (non-revoked, unexpired) tokens — the mint-cap check. */
  async countActiveAgentTokens(): Promise<number> {
    const rows = await this.db.query<{n: number | string}>(
      'SELECT count(*)::int AS n FROM agent_tokens WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())',
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** List every token (redacted), newest first — revoked/expired ones included and
   *  flagged, for provenance. The secret hash is never selected. */
  async listAgentTokens(): Promise<AgentTokenMeta[]> {
    const rows = await this.db.query<AgentTokenDbRow>(
      `SELECT ${AGENT_TOKEN_COLS} FROM agent_tokens ORDER BY created_at DESC`,
    );
    return rows.map(agentTokenMetaFromRow);
  }

  /**
   * Resolve a presented token by its hash — returns the row ONLY when it is LIVE
   * (not revoked, not past `expires_at`). An absent/revoked/expired hash ⇒ `null`,
   * so the caller HARD-401s rather than downgrading to a guest.
   */
  async resolveAgentToken(tokenHash: string): Promise<AgentTokenRow | null> {
    const rows = await this.db.query<{id: string; name: string; subject: string; issuer: string; scope: string; remote_ok: boolean}>(
      `SELECT id, name, subject, issuer, scope, remote_ok FROM agent_tokens
       WHERE token_hash = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
      [tokenHash],
    );
    if (rows.length === 0) return null;
    const r = rows[0];
    return {id: r.id, name: r.name, subject: r.subject, issuer: r.issuer, scope: r.scope as AgentTokenScope, remoteOk: r.remote_ok === true};
  }

  /** Hashes of the live tokens (at most {@link AGENT_TOKEN_CAP}), to answer a proof request. */
  async liveAgentTokenHashes(): Promise<string[]> {
    const rows = await this.db.query<{token_hash: string}>(
      `SELECT token_hash FROM agent_tokens
       WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
    );
    return rows.map((row) => row.token_hash);
  }

  /** Best-effort debounced `last_used_at` touch (skips a write within ~60s of the
   *  last so a busy agent doesn't write on every request). */
  async touchAgentTokenUsed(id: string): Promise<void> {
    await this.db.query(
      `UPDATE agent_tokens SET last_used_at = now() WHERE id = $1
         AND (last_used_at IS NULL OR last_used_at < now() - interval '60 seconds')`,
      [id],
    );
  }

  /** Fresh durable credential state for an already authenticated stream. Never cached. */
  async getStreamAgentToken(id: string): Promise<AgentTokenMeta | null> {
    const rows = await this.db.query<AgentTokenDbRow>(
      `SELECT ${AGENT_TOKEN_COLS} FROM agent_tokens WHERE id = $1 AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > now())`, [id],
    );
    return rows.length ? agentTokenMetaFromRow(rows[0]) : null;
  }

  /** Local eager termination; remote processes also recheck the durable row per event. */
  onAgentTokenRevoked(listener: (id: string) => void): () => void {
    this.sharedState.agentTokenRevocations.add(listener);
    return () => { this.sharedState.agentTokenRevocations.delete(listener); };
  }

  /** Revoke a token by id (sets `revoked_at`; the row lingers for provenance).
   *  Returns `true` when a not-yet-revoked row was revoked. */
  async revokeAgentToken(id: string): Promise<boolean> {
    const rows = await this.db.query<{id: string}>(
      'UPDATE agent_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL RETURNING id',
      [id],
    );
    if (rows.length) {
      for (const listener of this.sharedState.agentTokenRevocations) listener(id);
    }
    return rows.length > 0;
  }

  /**
   * Let a token that works over the internet save web pages, or stop it. The change and its
   * entry in the log are stored together, or neither is. `null` when there is no such token,
   * `'refused'` when it can't have this. Turning it off always works.
   */
  async setAgentTokenWebPages(id: string, on: boolean, author: Principal): Promise<AgentTokenMeta | 'refused' | null> {
    return this.db.begin(async (tx) => {
      const [row] = await tx.query<AgentTokenDbRow>(`SELECT ${AGENT_TOKEN_COLS} FROM agent_tokens WHERE id::text = $1 FOR UPDATE`, [id]);
      if (!row || (on && row.revoked_at != null)) return null;
      const meta = agentTokenMetaFromRow(row);
      const expired = meta.expiresAt !== null && Date.parse(meta.expiresAt) <= Date.now();
      if (on && (expired || !meta.remote || meta.scope !== 'write')) return 'refused';
      if (meta.webPages === on) return meta;
      await tx.query('UPDATE agent_tokens SET web_pages = $2 WHERE id::text = $1', [id, on]);
      await this.logEditOn(tx, {pageId: null, author, kind: WEB_ENTRY.change, summary: `${on ? 'on' : 'off'} ${id}`});
      return {...meta, webPages: on};
    });
  }

  /**
   * Log an address that an agent is about to have requested. Resolves to why it may not be, if
   * so, and then nothing is logged. The token's row is locked: of several requests at once,
   * each counts the others, and none starts after the switch was turned off.
   */
  async noteWebAddress(tokenId: string, author: Principal, address: string, redirected: boolean): Promise<'off' | 'hour' | 'day' | null> {
    return this.db.begin(async (tx) => {
      const [token] = await tx.query<{id: string}>(
        `SELECT id FROM agent_tokens WHERE id::text = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
           AND scope = 'write' AND (web_pages OR NOT remote_ok) FOR UPDATE`, [tokenId]);
      if (!token) return 'off';
      if (!redirected) {
        const [asked] = await tx.query<{hour: number | string; day: number | string}>(
          `SELECT count(*) FILTER (WHERE created_at > now() - interval '1 hour') AS hour, count(*) AS day FROM edit_log
           WHERE kind = '${WEB_ENTRY.address}' AND assertion_kid = $1 AND created_at > now() - interval '1 day'`, [tokenId]);
        if (Number(asked.hour) >= WEB_PAGE_LIMITS.hour) return 'hour';
        if (Number(asked.day) >= WEB_PAGE_LIMITS.day) return 'day';
      }
      await this.logEditOn(tx, {
        pageId: null, author: {...author, assertion: {...author.assertion, kid: tokenId}},
        kind: redirected ? WEB_ENTRY.redirect : WEB_ENTRY.address, summary: address.length > MAX_LOGGED_ADDRESS ? `${address.slice(0, MAX_LOGGED_ADDRESS)}${CUT}` : address});
      return null;
    });
  }

  /** What agents asked for from the web, and changes to who may, newest first. `before` is the id of an entry. */
  async listAgentWebPages({before, limit = 50}: {before?: string; limit?: number} = {}): Promise<AgentWebLog> {
    const most = Math.max(1, Math.min(200, Math.trunc(limit)));
    const rows = await this.db.query<{id: string; created_at: Date | string; kind: string; summary: string; author_name: string; token_id: string | null; token_name: string | null}>(
      `SELECT e.id, e.created_at, e.kind, e.summary, e.author_name, e.token_id, t.name AS token_name
       FROM (SELECT *, CASE WHEN kind = '${WEB_ENTRY.change}' THEN split_part(summary, ' ', 2) ELSE assertion_kid END AS token_id FROM edit_log
             WHERE kind IN ('${WEB_ENTRY.address}', '${WEB_ENTRY.redirect}', '${WEB_ENTRY.change}')) e
       LEFT JOIN agent_tokens t ON t.id::text = e.token_id
       ${before ? 'WHERE (e.created_at, e.id) < (SELECT created_at, id FROM edit_log WHERE id::text = $2)' : ''}
       ORDER BY e.created_at DESC, e.id DESC LIMIT $1`, before ? [most + 1, before] : [most + 1]);
    const entries = rows.slice(0, most).map(({kind, summary, ...row}): AgentWebEntry => {
      const change = kind === WEB_ENTRY.change;
      return {
        id: row.id, at: toIso(row.created_at), tokenId: row.token_id ?? '', tokenName: row.token_name,
        kind: change ? (summary.startsWith('on ') ? 'on' : 'off') : kind === WEB_ENTRY.redirect ? 'redirect' : 'address',
        address: change ? '' : summary, ...(!change && summary.endsWith(CUT) ? {cut: true} : {}), by: change ? row.author_name : '',
      };
    });
    return {entries, more: rows.length > most};
  }

  // ── able OAuth/OIDC relying-party state (ABLE-1) ──────────────────────────

  /** Persist one short-lived authorization request. The caller hashes the
   * OAuth state and encrypts the PKCE verifier before crossing this boundary. */
  async createAbleOidcState(input: {
    stateHash: string;
    codeVerifierCiphertext: string;
    codeVerifierIv: string;
    nonce: string;
    handoffState: string;
    redirectUri: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.db.begin(async (tx) => {
      await tx.query('DELETE FROM able_oidc_states WHERE expires_at <= now()');
      const [live] = await tx.query<{count: number}>('SELECT COUNT(*)::int AS count FROM able_oidc_states');
      if (live.count >= MAX_ABLE_OIDC_STATES) {
        throw new AbleOidcError(429, 'too many pending able sign-in requests');
      }
      await tx.query(
        `INSERT INTO able_oidc_states
          (state_hash, code_verifier_ciphertext, code_verifier_iv, nonce, handoff_state, redirect_uri, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.stateHash,
          input.codeVerifierCiphertext,
          input.codeVerifierIv,
          input.nonce,
          input.handoffState,
          input.redirectUri,
          input.expiresAt,
        ],
      );
    });
  }

  /** Atomically consume a live state row. A replay, mismatch, or expired row all
   * collapse to `null`; deletion happens before any token-endpoint request. */
  async consumeAbleOidcState(stateHash: string, now: Date): Promise<{
    codeVerifierCiphertext: string;
    codeVerifierIv: string;
    nonce: string;
    handoffState: string;
    redirectUri: string;
  } | null> {
    const rows = await this.db.query<{
      code_verifier_ciphertext: string;
      code_verifier_iv: string;
      nonce: string;
      handoff_state: string;
      redirect_uri: string;
    }>(
      `DELETE FROM able_oidc_states
       WHERE state_hash = $1 AND expires_at > $2
       RETURNING code_verifier_ciphertext, code_verifier_iv, nonce, handoff_state, redirect_uri`,
      [stateHash, now],
    );
    if (rows.length === 0) return null;
    const row = rows[0];
    return {
      codeVerifierCiphertext: row.code_verifier_ciphertext,
      codeVerifierIv: row.code_verifier_iv,
      nonce: row.nonce,
      handoffState: row.handoff_state,
      redirectUri: row.redirect_uri,
    };
  }

  /** Load the encrypted per-instance Ed25519 bridge key. */
  async getAbleOidcBridgeKey(issuer: string): Promise<{
    publicJwk: import('@book.dev/sdk').Jwk;
    privateKeyCiphertext: string;
    privateKeyIv: string;
  } | null> {
    const rows = await this.db.query<{
      public_jwk: import('@book.dev/sdk').Jwk | string;
      private_key_ciphertext: string;
      private_key_iv: string;
        }>(
        'SELECT public_jwk, private_key_ciphertext, private_key_iv FROM able_oidc_bridge_keys WHERE issuer = $1',
        [issuer],
        );
    if (rows.length === 0) return null;
    return {
      publicJwk: parseJson<import('@book.dev/sdk').Jwk>(rows[0].public_jwk, {} as import('@book.dev/sdk').Jwk),
      privateKeyCiphertext: rows[0].private_key_ciphertext,
      privateKeyIv: rows[0].private_key_iv,
    };
  }

  /** Insert the encrypted bridge key if none exists. The conflict-safe insert
   * prevents two simultaneous first logins from minting mutually invalid keys. */
  async createAbleOidcBridgeKey(input: {
    issuer: string;
    publicJwk: import('@book.dev/sdk').Jwk;
    privateKeyCiphertext: string;
    privateKeyIv: string;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO able_oidc_bridge_keys
        (issuer, public_jwk, private_key_ciphertext, private_key_iv)
       VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (issuer) DO NOTHING`,
      [input.issuer, JSON.stringify(input.publicJwk), input.privateKeyCiphertext, input.privateKeyIv],
    );
  }

  /** Rotate a bridge key whose ciphertext can no longer be decrypted (normally
   * after an operator deliberately changes the able client secret). */
  async rotateAbleOidcBridgeKey(input: {
    issuer: string;
    publicJwk: import('@book.dev/sdk').Jwk;
    privateKeyCiphertext: string;
    privateKeyIv: string;
  }): Promise<void> {
    await this.db.query(
      `UPDATE able_oidc_bridge_keys SET
         public_jwk = $2::jsonb,
         private_key_ciphertext = $3,
         private_key_iv = $4,
         updated_at = now()
       WHERE issuer = $1`,
      [input.issuer, JSON.stringify(input.publicJwk), input.privateKeyCiphertext, input.privateKeyIv],
    );
  }

  /** Upsert an encrypted refresh token for the upstream subject. */
  async setAbleOidcRefreshToken(input: {
    issuer: string;
    subject: string;
    tokenCiphertext: string;
    tokenIv: string;
    assertionJti: string;
  }): Promise<void> {
    await this.db.query(
      `INSERT INTO able_oidc_refresh_tokens (issuer, subject, token_ciphertext, token_iv, assertion_jti)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (issuer, subject) DO UPDATE SET
         token_ciphertext = EXCLUDED.token_ciphertext,
         token_iv = EXCLUDED.token_iv,
         assertion_jti = EXCLUDED.assertion_jti,
         updated_at = now()`,
      [input.issuer, input.subject, input.tokenCiphertext, input.tokenIv, input.assertionJti],
    );
  }

  /** Atomically take an encrypted upstream refresh token. Deleting before the
   * network exchange serializes renewal for a subject and prevents two callers
   * from replaying a single-use rotating token. */
  async consumeAbleOidcRefreshToken(issuer: string, subject: string, assertionJti: string): Promise<{
    tokenCiphertext: string;
    tokenIv: string;
  } | null> {
    const rows = await this.db.query<{token_ciphertext: string; token_iv: string}>(
      `DELETE FROM able_oidc_refresh_tokens
       WHERE issuer = $1 AND subject = $2 AND assertion_jti = $3
       RETURNING token_ciphertext, token_iv`,
      [issuer, subject, assertionJti],
    );
    if (rows.length === 0) return null;
    return {tokenCiphertext: rows[0].token_ciphertext, tokenIv: rows[0].token_iv};
  }

  /** Store a refresh token in place of the one a renewal took: the next one, or the same
   * again when the renewal didn't happen. One stored meanwhile, by a new sign-in, stays,
   * and the answer is false. */
  async replaceTakenAbleOidcRefreshToken(input: {
    issuer: string;
    subject: string;
    tokenCiphertext: string;
    tokenIv: string;
    assertionJti: string;
  }): Promise<boolean> {
    const rows = await this.db.query(
      `INSERT INTO able_oidc_refresh_tokens (issuer, subject, token_ciphertext, token_iv, assertion_jti)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (issuer, subject) DO NOTHING
       RETURNING 1 AS stored`,
      [input.issuer, input.subject, input.tokenCiphertext, input.tokenIv, input.assertionJti],
    );
    return rows.length > 0;
  }

  /** Remove any upstream refresh credential for a signed-out able subject. */
  async deleteAbleOidcRefreshToken(issuer: string, subject: string): Promise<void> {
    await this.db.query(
      'DELETE FROM able_oidc_refresh_tokens WHERE issuer = $1 AND subject = $2',
      [issuer, subject],
    );
  }

  /** The instance's multi-user policy (guest gate + trusted issuers), with
   *  defaults filled in. Cheap — one settings row. */
  async getInstanceConfig(): Promise<InstanceConfig> {
    const rows = await this.db.query<{value: InstanceConfig | string}>(
      'SELECT value FROM settings WHERE key = \'instance\'',
    );
    return policyFrom(parseJson<Partial<InstanceConfig>>(rows[0]?.value, {}));
  }

  /**
   * Ensure the instance has a stable, opaque `instanceId` (STAB-5), minting +
   * persisting one on first use and returning the existing id otherwise. Called
   * once at startup so the id is stable across restarts. Idempotent: a concurrent
   * double-call at most re-persists the same value (last-writer-wins on the single
   * `instance` row). The id is a non-secret coordinate — it authorizes nothing.
   */
  async ensureInstanceId(): Promise<string> {
    const config = await this.getInstanceConfig();
    if (config.instanceId) return config.instanceId;
    const instanceId = randomUUID();
    await this.updateInstanceConfig({instanceId});
    return instanceId;
  }

  /** Refuse a list of sign-in services that gives other values to one whose keys come with
   * the app or are kept by this server. */
  async requireSignInServices(next: TrustedIssuerConfig[], current: TrustedIssuerConfig[]): Promise<void> {
    requireAccountServiceAsIs(next);
    for (const entry of next) {
      const own = await this.getAbleOidcBridgeKey(entry.issuer);
      if (own) requireOwnKeyAsIs(entry, own.publicJwk, current);
    }
  }

  /** A list of sign-in services as it counts: with the keys that come with the app, and those
   * that this server keeps. */
  private async asItCounts(list: TrustedIssuerConfig[]): Promise<TrustedIssuerConfig[]> {
    return Promise.all(policyFrom({trustedIssuers: list}).trustedIssuers.map(async (entry) => {
      const own = await this.getAbleOidcBridgeKey(entry.issuer);
      return own ? withOwnKey(entry, own.publicJwk) : entry;
    }));
  }

  /** Refuse a list of sign-in services that changes the one the owner signs in through. */
  async requireOwnersService(next: TrustedIssuerConfig[]): Promise<void> {
    const {ownerSubject, trustedIssuers} = await this.getInstanceConfig();
    if (ownerSubject) requireOwnersServiceAsIs(await this.asItCounts(next), await this.asItCounts(trustedIssuers), ownerSubject);
  }

  /** Atomically shallow-merge a patch into the instance policy and persist it. */
  async updateInstanceConfig(patch: Partial<InstanceConfig>, still?: StillAllowed): Promise<InstanceConfig> {
    const next = await this.db.begin(async (tx) => {
      // Materialize the singleton before locking it. The INSERT's unique-key
      // conflict also serializes two first-ever config writes on real Postgres;
      // afterward every writer locks and re-reads the winner's complete value.
      await tx.query(
        'INSERT INTO settings (key, value) VALUES (\'instance\', \'{}\'::jsonb) ON CONFLICT (key) DO NOTHING',
      );
      const rows = await tx.query<{value: InstanceConfig | string}>(
        'SELECT value FROM settings WHERE key = \'instance\' FOR UPDATE',
      );
      await still?.(new PageStore(tx));
      const current = policyFrom(parseJson<Partial<InstanceConfig>>(rows[0]?.value, {}));
      if (patch.trustedIssuers !== undefined) {
        const then = new PageStore(tx);
        await then.requireSignInServices(patch.trustedIssuers, current.trustedIssuers);
        // An older version reads the keys from here.
        patch = {...patch, trustedIssuers: await then.asItCounts(patch.trustedIssuers)};
      }
      const merged = policyFrom({...current, ...patch, usualBefore: current.usualBefore, webAddressSignInTurn: current.webAddressSignInTurn});
      if (patch.webAddressSignIn) merged.webAddressSignInTurn = randomUUID();
      else if (patch.webAddressSignIn === false) {
        // Whoever turns it off saw it as it was before. By now somebody may have turned it on again.
        if (current.webAddressSignIn && patch.webAddressSignInTurn !== current.webAddressSignInTurn) {
          throw new HTTPException(409, {message: 'everyone signs in at the web address since a newer choice'});
        }
        delete merged.webAddressSignInTurn;
      }
      // Remembered while every page is public, and only then.
      if (merged.defaultVisibility !== 'public') delete merged.usualBefore;
      else if (current.defaultVisibility === 'restricted') merged.usualBefore = 'restricted';

      // Un-claim guard (OB-190; OB-182 §2.6, B2). A claim is **one-way**: once an
      // instance has an `ownerSubject`, this writer must NEVER let it be cleared or
      // re-pointed. The shallow merge above would otherwise honour a patch carrying
      // `ownerSubject: undefined` (erasing the pin → next read is unclaimed → the
      // rule-0 anonymous-world-write short-circuit re-opens). Re-setting the same
      // value is idempotent and allowed; the first claim (from unset) is allowed —
      // the transactional first-writer-wins CAS for the claim itself is OB-191.
      if (current.ownerSubject && merged.ownerSubject !== current.ownerSubject) {
        // 409 (not a 500): clearing/re-pointing a claimed owner is a conflicting
        // request, so `PUT /api/instance {ownerSubject:null}` surfaces as 409.
        throw new HTTPException(409, {
          message: 'ownerSubject is claim-once and cannot be cleared or changed (OB-182 §2.6)',
        });
      }
      // Config footgun guard (OB-182 §2.4, Sasha N2): `emailAuthority` MUST be a
      // trusted issuer. If it names an issuer the instance doesn't trust, no token
      // from it ever verifies, so every persona / email-ACL grant silently stops
      // matching (it fails *safe* → deny, but invisibly). Reject the write instead
      // of letting the policy drift into that dead state.
      assertEmailAuthorityTrusted(merged);
      await tx.query('UPDATE settings SET value = $1::jsonb WHERE key = \'instance\'', [JSON.stringify(merged)]);
      return merged;
    });
    this.bumpAccess(); // guest gate / issuers / owner all change decisions (Collab T1)
    return next;
  }

  /**
   * Atomically claim instance ownership (OB-182 §2.6 B2, the TOCTOU close). Binds
   * `ownerSubject` to a verified subject via a **compare-and-set**: the UPDATE
   * only matches while `ownerSubject` is still unset (`WHERE NOT (value ?
   * 'ownerSubject')`), so a racing second claimant's update affects **0 rows** and
   * loses — first-writer-wins, never a read-modify-write of the whole blob. At the
   * claim, in the **same transaction**, the §2.6 bootstrap fires atomically: set
   * `ownerSubject`; set `defaultVisibility='members'` (Fork 1); downgrade
   * `guestAccess 'write'→'read'` (Fork 2, defense in depth); default
   * `emailAuthority` to account.book.pub. Existing policy (trustedIssuers,
   * audience, …) is preserved. Returns the resulting config and whether THIS call
   * won the claim (`claimed:false` ⇒ already owned — the caller should 409/observe
   * the winner). Caller verifies the subject is its own jws subject (route). `confirm` throws
   * unless a person said yes to this change from the owner there is.
   */
  async claimOwnership(subject: string, confirm?: (owner: string | null) => void): Promise<{config: InstanceConfig; claimed: boolean}> {
    return this.db.begin(async (tx) => {
      // Ensure a settings row exists to target, without clobbering any stored
      // policy (an empty `{}` is read as the defaults).
      await tx.query(
        'INSERT INTO settings (key, value) VALUES (\'instance\', \'{}\'::jsonb) ON CONFLICT (key) DO NOTHING',
      );
      // Lock + read the row. `FOR UPDATE` serializes a concurrent claimant on real
      // Postgres (the second blocks here, then re-reads the committed, now-claimed
      // row); PGlite already serializes via its single-connection mutex.
      const rows = await tx.query<{value: InstanceConfig | string}>(
        'SELECT value FROM settings WHERE key = \'instance\' FOR UPDATE',
      );
      const current = policyFrom(parseJson<Partial<InstanceConfig>>(rows[0]?.value, {}));
      confirm?.(current.ownerSubject ?? null);
      // Already claimed ⇒ this caller lost the race (or it's a re-claim attempt).
      if (current.ownerSubject) return {config: current, claimed: false};

      const next: InstanceConfig = {
        ...current,
        ownerSubject: subject,
        defaultVisibility: current.defaultVisibility ?? 'members',
        guestAccess: current.guestAccess === 'write' ? 'read' : current.guestAccess,
        emailAuthority: current.emailAuthority ?? DEFAULT_ACCOUNT_URL,
      };
      assertEmailAuthorityTrusted(next);

      const updated = await tx.query<{value: unknown}>(
        `UPDATE settings SET value = $1::jsonb
           WHERE key = 'instance' AND NOT (value ? 'ownerSubject')
           RETURNING value`,
        [JSON.stringify(next)],
      );
      // CAS lost (a concurrent claim slipped in between read and write) ⇒ 0 rows.
      // Re-read so we return the *winning* config, not our rejected one.
      if (updated.length === 0) {
        const after = await tx.query<{value: InstanceConfig | string}>(
          'SELECT value FROM settings WHERE key = \'instance\'',
        );
        return {
          config: policyFrom(parseJson<Partial<InstanceConfig>>(after[0]?.value, {})),
          claimed: false,
        };
      }
      this.bumpAccess(); // a fresh owner claim narrows the guest gate (Collab T1)
      return {config: next, claimed: true};
    });
  }

  /**
   * Re-point a CLAIMED `ownerSubject` (the claim-once escape hatch). Issuer or
   * subject drift — an account migration, a re-issued identity — leaves the real
   * owner permanently mismatched against the pinned `iss#sub`, and
   * {@link updateInstanceConfig} correctly refuses to touch it (409). This is the
   * one sanctioned mutation: swap the pin to another verified subject, WITHOUT
   * re-running the §2.6 claim bootstrap (visibility/guest-gate/authority were set
   * at the original claim and must not be re-tightened by a repair). WHO may call
   * this is the route's job (machine owner over the trusted local transport, to
   * their own verified subject only — never clearable, so the rule-0
   * anonymous-world-write short-circuit can never be re-opened by a repair).
   * Repairing an UNCLAIMED instance is refused — that's a claim, and claims go
   * through the {@link claimOwnership} CAS, which also explains `confirm`.
   */
  async repairOwnership(subject: string, confirm?: (owner: string | null) => void): Promise<InstanceConfig> {
    return this.db.begin(async (tx) => {
      const rows = await tx.query<{value: InstanceConfig | string}>(
        'SELECT value FROM settings WHERE key = \'instance\' FOR UPDATE',
      );
      const current = policyFrom(parseJson<Partial<InstanceConfig>>(rows[0]?.value, {}));
      if (!current.ownerSubject) {
        throw new HTTPException(409, {message: 'this instance is unclaimed — ownership must be claimed, not repaired'});
      }
      if (current.ownerSubject === subject) return current; // idempotent no-op
      confirm?.(current.ownerSubject);
      const next: InstanceConfig = {...current, ownerSubject: subject};
      await tx.query(
        'UPDATE settings SET value = $1::jsonb WHERE key = \'instance\'',
        [JSON.stringify(next)],
      );
      this.bumpAccess(); // the owner rung of every decision just moved (Collab T1)
      return next;
    });
  }

  // ── Scheduled-backup policy (OB-166) ──────────────────────────────────────────

  /** The scheduled-backup policy, with defaults filled in. */
  async getBackupConfig(): Promise<BackupConfig> {
    const rows = await this.db.query<{value: BackupConfig | string}>(
      'SELECT value FROM settings WHERE key = \'backups\'',
    );
    const stored = rows.length > 0 ? parseJson<Partial<BackupConfig>>(rows[0].value, {}) : {};
    const config: BackupConfig = {
      ...DEFAULT_BACKUP_CONFIG,
      ...stored,
      // Nested records merge so a newly-added cadence keeps its default.
      cadences: {...DEFAULT_BACKUP_CONFIG.cadences, ...stored.cadences},
      keep: {...DEFAULT_BACKUP_CONFIG.keep, ...stored.keep},
      lastRun: {...stored.lastRun},
      lastSkippedCount: {...stored.lastSkippedCount},
      failures: {...stored.failures},
    };
    // Default-on (opt-out): backups now default enabled. The `backups` settings row
    // is written at a single site — `updateBackupConfig` (owner-gated PUT /api/backups
    // or the scheduler's `lastRun`) — and nothing seeds it on install/import, so "no
    // row" is exactly "never configured". Apply the default-on override ONLY when no
    // row exists; once a row is present its stored `enabled` is honoured as-is. This
    // enables never-configured instances without silently re-enabling anyone who
    // deliberately toggled backups off (their row carries `enabled:false`).
    if (rows.length === 0) config.enabled = DEFAULT_BACKUP_CONFIG.enabled;
    return config;
  }

  /** Shallow-merge a patch into the backup policy and persist it. */
  async updateBackupConfig(patch: Partial<BackupConfig>): Promise<BackupConfig> {
    const current = await this.getBackupConfig();
    const next: BackupConfig = {
      ...current,
      ...patch,
      cadences: {...current.cadences, ...patch.cadences},
      keep: {...current.keep, ...patch.keep},
      lastRun: {...current.lastRun, ...patch.lastRun},
      lastSkippedCount: {...current.lastSkippedCount, ...patch.lastSkippedCount},
      // Internal scheduler writes pass the complete failure map so a successful
      // cadence can remove its entry instead of a nested merge resurrecting it.
      failures: patch.failures === undefined ? {...current.failures} : {...patch.failures},
      // The moment the user sets the master switch, record that so the default-on
      // migration above never overrides their choice on the next read. Non-switch
      // patches (e.g. the scheduler recording `lastRun`) don't flip the marker.
      userSetEnabled: current.userSetEnabled || patch.enabled !== undefined,
    };
    await this.db.query(
      `INSERT INTO settings (key, value) VALUES ('backups', $1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(next)],
    );
    return next;
  }

  // ── Sharing & access: roster, per-page visibility + ACL (OB-189) ──────────────
  //
  // Storage ops behind the OB-182 §1 `authorize()` decision. This layer is pure
  // CRUD + the §4.3 invite-claim rewrite; it does NOT enforce access on routes or
  // streams (that wiring — `requireAccess`, principal-aware fan-out, the request →
  // `AccessCtx` build — is OB-190) and it does not resolve `inherit` up the parent
  // chain (the effective-visibility walk is assembled by OB-190 from these reads).

  /** Every roster row, newest first. */
  async listMembers(): Promise<Member[]> {
    const rows = await this.db.query<MemberRow>(
      `SELECT ${MEMBER_COLS} FROM members ORDER BY created_at DESC`,
    );
    return rows.map(memberFromRow);
  }

  /**
   * Add a roster row (OB-182 §2.1). A row is an EMAIL PERSONA (`email` set,
   * `subject` NULL until claimed) or a SUBJECT/handle MEMBER (`subject` set).
   * `status` is **required and always written explicitly** — an email invite must
   * pass `status='invited'` and never inherit the column's `'active'` default
   * (Sasha N1). For an email row, `issuer` pins the email-authority (B1); it
   * defaults to the instance's `emailAuthority` when omitted.
   */
  async addMember(input: AddMemberInput, still?: StillAllowed): Promise<Member> {
    const email = normalizeEmail(input.email);
    const subject = input.subject ?? null;
    if (!email && !subject) throw new Error('a member needs a subject or an email');
    const issuer = input.issuer ?? (await this.getInstanceConfig()).emailAuthority ?? DEFAULT_ACCOUNT_URL;
    const rows = await this.membersTx(still, (tx) => tx.query<MemberRow>(
      `INSERT INTO members (id, subject, email, issuer, role, status, source, invited_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${MEMBER_COLS}`,
      [randomUUID(), subject, email, issuer, input.role ?? 'viewer', input.status, input.source ?? 'local', input.invitedBy ?? null],
    ));
    this.bumpAccess(); // a new roster grant can change decisions (Collab T1)
    return memberFromRow(rows[0]);
  }

  /** Changes to the members happen one after another, and only while whoever makes one may:
   *  the one before can have been about them. */
  private membersTx<T>(still: StillAllowed | undefined, change: (tx: Db) => Promise<T>): Promise<T> {
    return this.pageWriteTx(async (tx) => {
      await tx.query('SELECT value FROM settings WHERE key = \'instance\' FOR SHARE');
      await tx.query('SELECT 1 FROM members ORDER BY id FOR UPDATE');
      await still?.(new PageStore(tx));
      return change(tx);
    });
  }

  /** Patch a roster row's bound subject / role / status (activate, suspend, …). */
  async updateMember(id: string, patch: MemberPatch, still?: StillAllowed): Promise<Member | null> {
    const rows = await this.membersTx(still, (tx) => tx.query<MemberRow>(
      `UPDATE members SET
         subject = COALESCE($2, subject),
         role    = COALESCE($3, role),
         status  = COALESCE($4, status)
       WHERE id = $1
       RETURNING ${MEMBER_COLS}`,
      [id, patch.subject ?? null, patch.role ?? null, patch.status ?? null],
    ));
    if (rows.length > 0) this.bumpAccess(); // role/status change alters decisions (Collab T1)
    return rows.length > 0 ? memberFromRow(rows[0]) : null;
  }

  /** Remove a roster row by id. */
  async removeMember(id: string, still?: StillAllowed): Promise<boolean> {
    const rows = await this.membersTx(still, (tx) => tx.query('DELETE FROM members WHERE id = $1 RETURNING id', [id]));
    if (rows.length > 0) this.bumpAccess(); // a revoked grant removes access (Collab T1)
    return rows.length > 0;
  }

  /**
   * Reconcile the bound library's roster into the local `members` table (OB-199)
   * — the durable side of "instance ↔ library". The desired set (already
   * owner-reconciled + deduped + site-owner-filtered by the caller) is projected
   * onto `source='managed'` rows ONLY; `source='local'` rows (the OB-191 invite
   * path) are never read-for-write nor deleted, so a local invite and a managed
   * member coexist. The whole reconcile runs in one transaction:
   *
   *  - **upsert** a managed row per desired entry (insert when absent; on an
   *    existing managed row only the `role` is reconciled — `subject`/`status` are
   *    owned by the claim flow and never downgraded by a later sync);
   *  - **remove** managed rows no longer in the desired set (dropped from the
   *    library) — never a local row;
   *  - **skip** a desired entry whose identity a LOCAL row already covers (don't
   *    clobber the local invite, and don't collide on the unique index — coexist).
   *
   * Each entry is stored in one of the two roster shapes (§2.1): a `subject`-keyed
   * member (`status='active'`) when a bound subject is known, else an `email`
   * persona (`status='invited'`, bound on first sign-in by {@link claimMemberships}).
   * Idempotent — an unchanged roster is a no-op.
   */
  async syncManagedRoster(desired: ManagedMemberInput[]): Promise<RosterSyncResult> {
    return this.db.begin(async (tx) => {
      const rows = await tx.query<MemberRow>(`SELECT ${MEMBER_COLS} FROM members ORDER BY id FOR UPDATE`);
      // Index existing rows by their identity keys, partitioned by provenance.
      const managedBySubject = new Map<string, MemberRow>();
      const managedByEmail = new Map<string, MemberRow>();
      const localSubjects = new Set<string>();
      const localEmails = new Set<string>();
      for (const row of rows) {
        const email = row.email ? row.email.toLowerCase() : null;
        if (row.source === 'managed') {
          if (row.subject) managedBySubject.set(row.subject, row);
          if (email) managedByEmail.set(email, row);
        } else {
          if (row.subject) localSubjects.add(row.subject);
          if (email) localEmails.add(email);
        }
      }

      const kept = new Set<string>();
      let added = 0;
      let updated = 0;
      let skipped = 0;

      const reconcileRole = async (row: MemberRow, role: MemberRole): Promise<void> => {
        kept.add(row.id);
        // Only the role is reconciled — never the binding (subject/status), which a
        // claimed managed persona owns; a later sync must not unbind or demote it.
        if (row.role !== role) {
          await tx.query('UPDATE members SET role = $2 WHERE id = $1', [row.id, role]);
          updated += 1;
        }
      };

      for (const want of desired) {
        if (want.subject) {
          const existing = managedBySubject.get(want.subject);
          if (existing) {
            await reconcileRole(existing, want.role);
            continue;
          }
          // A local invite already grants this subject — leave it authoritative.
          if (localSubjects.has(want.subject)) {
            skipped += 1;
            continue;
          }
          await tx.query(
            `INSERT INTO members (id, subject, email, issuer, role, status, source)
             VALUES ($1, $2, NULL, $3, $4, 'active', 'managed')`,
            [randomUUID(), want.subject, want.issuer, want.role],
          );
          added += 1;
        } else if (want.email) {
          const email = want.email.toLowerCase();
          const existing = managedByEmail.get(email);
          if (existing) {
            await reconcileRole(existing, want.role);
            continue;
          }
          // A local invite/persona already owns this email — don't clobber/collide.
          if (localEmails.has(email)) {
            skipped += 1;
            continue;
          }
          await tx.query(
            `INSERT INTO members (id, subject, email, issuer, role, status, source)
             VALUES ($1, NULL, $2, $3, $4, 'invited', 'managed')`,
            [randomUUID(), email, want.issuer, want.role],
          );
          added += 1;
        }
      }

      // Remove managed rows the library dropped — local rows are untouched.
      let removed = 0;
      for (const row of rows) {
        if (row.source !== 'managed' || kept.has(row.id)) continue;
        await tx.query('DELETE FROM members WHERE id = $1', [row.id]);
        removed += 1;
      }

      // Any roster change can alter a live decision (Collab T1); a pure no-op
      // reconcile leaves the epoch untouched so caches survive.
      if (added > 0 || updated > 0 || removed > 0) this.bumpAccess();
      return {added, updated, removed, skipped};
    });
  }

  /**
   * Resolve the principal's request-time roster role (OB-182 §2.1 / S3) — the
   * input to `AccessCtx.role`. Only `status='active'` rows bound to the
   * principal's `subject` count; a pure subject/handle member matches on subject
   * alone (any trusted issuer), a persona row additionally requires the ACTIVE
   * persona email under the pinned authority (`lower(email)==principal.email` AND
   * `issuer==emailAuthority`, B1). `invited`/`suspended` rows grant nothing, and
   * an email match NEVER yields a role directly. Returns the highest matching
   * role (admin ≻ viewer), or `null`. Non-`jws` principals always resolve to
   * `null` (N8 — guest/local/unverified are never roster members).
   */
  async resolveMemberRole(principal: Principal, cfg?: InstanceConfig): Promise<MemberRole | null> {
    if (principal.verifiedVia !== 'jws') return null;
    const config = cfg ?? (await this.getInstanceConfig());
    const emailOk = isEmailAuthoritative(principal, config) && !!principal.email;
    const personaEmail = principal.email?.toLowerCase();
    const rows = await this.db.query<{role: string; email: string | null; issuer: string}>(
      'SELECT role, email, issuer FROM members WHERE status = \'active\' AND subject = $1',
      [principal.subject],
    );
    let best: MemberRole | null = null;
    for (const row of rows) {
      const matches =
        row.email === null
          ? true // pure subject/handle member — bound subject is enough
          : emailOk && row.email.toLowerCase() === personaEmail && row.issuer === config.emailAuthority;
      if (matches) best = higherRole(best, row.role);
    }
    return best;
  }

  /**
   * The caller's *effective* instance role (P1-8) — what {@link InstanceInfo.youRole}
   * returns. Mirrors the `authorize()` ownership ladder so the UI reads from the
   * SAME source of truth as write enforcement:
   *
   *  - `owner` — the claimed owner (`jws` && `subject===ownerSubject`), or the
   *    loopback owner (`verifiedVia==='local'`).
   *  - `admin` / `viewer` — the active-persona roster role (via {@link resolveMemberRole}).
   *  - `null` — no special role (a guest / signed-in stranger).
   *
   * The `local` rung is here for defensive parity with `authorize()` (rule 1), NOT
   * the desktop request path: `resolvePrincipal` only ever yields `guest | jws |
   * unverified` — a `local` principal never arrives over a request (app.ts), and the
   * in-webview {@link LocalDataClient} hardcodes `owner` without calling this. Over
   * the desktop-owner IPC path this therefore returns `owner` when signed-in +
   * claimed, or `null` when the instance is still unclaimed (the caller is a guest
   * here); write in that unclaimed case is preserved by the CLIENT's coarse
   * guest-gate fallback (default `guestAccess:'write'`) — which must not be deleted
   * on the mistaken belief that the `local` rung covers the desktop owner.
   *
   * UI-only: a viewer renders read-only chrome, everyone else keeps whatever the
   * server's per-page `authorize()` actually grants.
   */
  async resolveEffectiveRole(principal: Principal, cfg?: InstanceConfig): Promise<EffectiveRole | null> {
    if (principal.verifiedVia === 'local') return 'owner'; // rule 1 (loopback owner)
    const config = cfg ?? (await this.getInstanceConfig());
    if (
      config.ownerSubject != null &&
      principal.verifiedVia === 'jws' &&
      principal.subject === config.ownerSubject
    ) {
      return 'owner'; // rule 2 (claimed owner)
    }
    return this.resolveMemberRole(principal, config); // rule 4 (roster) → admin | viewer | null
  }

  /** Whether AI works for somebody: for the owner and members, also on a device that connects
   *  directly, and for an agent by who made its token. A library without an owner has no
   *  members yet, and is open to whoever reaches it. */
  async mayUseAi(principal: Principal): Promise<boolean> {
    const {full: {ownerSubject}, role, device} = await this.accessBase(principal);
    if (principal.verifiedVia === 'device') return device === 'me' || role !== null;
    if (ownerSubject === undefined || principal.verifiedVia === 'local') return true;
    if (principal.verifiedVia !== 'jws' && principal.verifiedVia !== 'pat') return false;
    if (principal.subject === ownerSubject || role !== null) return true;
    return principal.verifiedVia === 'pat'
      && (await this.db.query('SELECT 1 FROM members WHERE status = \'active\' AND subject = $1', [principal.subject])).length > 0;
  }

  /** A page's stored audience scope plus its independent discovery posture, or
   *  `null` when the page doesn't exist. */
  async getPageVisibility(pageId: string, principal?: Principal): Promise<PageVisibilitySettings | null> {
    pageId = plainId(pageId);
    const nodes = await readAccessNodes(this.db, [pageId]);
    const page = nodes.get(pageId);
    if (!page) return null;
    const base = principal && await this.accessBase(principal);
    const library = (base?.full ?? await this.getInstanceConfig()).defaultVisibility ?? 'members';
    const {visibility, from} = foldAccess(new Map([...nodes, [pageId, {...page, visibility: 'inherit' as const, ownAccess: false}]]), library)(pageId)!;
    const own = from ? nodes.get(from)!.visibility : null;
    const underVisibility = page.visibilityUnder && foldAccess(nodes, library)(pageId)!.passes.visibility;
    const named = from && (!principal || this.decide(principal, nodes.get(from)!, foldAccess(nodes, library)(from)!, base!).canRead);
    return {
      visibility: page.visibility, listed: page.listed, under: !!page.visibilityUnder && page.visibilityUnder === page.visibility, ownAccess: page.ownAccess,
      ...(underVisibility && underVisibility !== page.visibility ? {underVisibility} : {}),
      above: from ? {visibility, page: named ? {id: from, name: nodes.get(from)!.name} : null, ...(own === visibility ? {} : {differs: true as const})} : null,
    };
  }

  /**
   * Update a page's audience scope and/or independent discovery posture. Returns
   * `false` when the page is missing. Deliberately does NOT touch `updated_at`:
   * neither setting is document content, so they must not look like an edit to
   * the mirror/mtimes.
   *
   * SECURITY (LGR-3 F3 — "flipping the books public"). The ledger's five host
   * pages MUST stay `restricted`: every ledger ROW is `inherit`, so its read
   * decision resolves through its database's host page — one `public` flip on a
   * host exposes every account, transaction, and posting to the whole internet,
   * and it is reachable by anyone with mere page-WRITE (i.e. any bookkeeper),
   * with no audit trail. Any non-`restricted` value on a ledger host is
   * therefore refused at the STORE layer (so browser-local mode is covered too).
   * Per-page ACL grants remain the sanctioned way to share the ledger.
   *
   * `internal: true` is the seed's own path ({@link LedgerStore.ensureSetup}),
   * which sets `restricted` on pages that are only becoming ledger hosts moments
   * later — it bypasses the guard, and nothing outside the store passes it.
   *
   * `under` extends the setting to the pages under this one, and `ownAccess` keeps the page
   * out of what is above it. Neither may open a page that `by` can't change. A page under
   * this one opens to nobody new unless the update includes those pages.
   */
  async setPageVisibility(
    pageId: string,
    value: PageVisibility | PageVisibilityUpdate,
    opts: {internal?: boolean; by?: Principal} = {},
  ): Promise<boolean> {
    pageId = plainId(pageId);
    const update: PageVisibilityUpdate = typeof value === 'string' ? {visibility: value} : value;
    if (!opts.internal && update.visibility !== undefined && update.visibility !== 'restricted' && (await this.isLedgerHostPage(pageId))) {
      throw new LedgerError(
        'managed',
        'the ledger and its databases must stay restricted — share them with per-page ACL grants instead of changing their visibility scope',
      );
    }
    if ((update.under || update.underForAll) && !opts.internal && await this.isLedgerPage(pageId)) throw new LedgerError('managed', 'the ledger is shared page by page');
    const changed = await this.pageWriteTx(async (tx) => {
      await lockAccessTree(tx);
      await this.requireStillWriteTx(tx, pageId, opts.by);
      await this.assertPageLiveTx(tx, pageId);
      const [before] = await tx.query<{visibility: PageVisibility; visibility_under: EffectiveVisibility | null; own_access: boolean; listed: boolean}>(
        'SELECT visibility, visibility_under, own_access, listed FROM pages WHERE id = $1',
        [pageId],
      );
      if (!before) return null;
      const visibility = update.visibility ?? before.visibility;
      if (update.under && visibility === 'inherit' && update.visibility === undefined) throw new HTTPException(400, {message: 'choose who can open this page before including the pages under it'});
      // Left out, what the pages under this one have stays as it is, unless the page itself
      // becomes more closed than that.
      const stated = update.underForAll ?? update.under;
      const had = before.visibility_under;
      const ownAccess = update.ownAccess ?? before.own_access;
      // Nobody from above reaches a page that is only for the people added to it.
      if (update.reach && before.own_access && visibility !== 'restricted') {
        const library = await this.libraryVisibility(tx);
        const within = await accessWithin(tx, [pageId], library);
        const can = opts.by ? await this.accessCheck(tx, opts.by, within) : null;
        const {names, more} = addedAbove(within.nodes, pageId, library, (id) => !can || can(id).canWrite).reachers;
        if (more !== update.reach.more || [...names].sort().join('\n') !== [...update.reach.names].sort().join('\n')) {
          throw new HTTPException(409, {message: 'who can open the pages above has changed'});
        }
      }
      if (update.usual) {
        const nodes = await readAccessNodes(tx, [pageId]);
        const now = foldAccess(new Map([...nodes, [pageId, {...nodes.get(pageId)!, visibility, ownAccess}]]), await this.libraryVisibility(tx))(pageId)!.visibility;
        if (now !== update.usual) throw new HTTPException(409, {message: 'who can usually open this page has changed'});
      }
      const under = stated !== undefined ? (stated && visibility !== 'inherit' ? visibility : null)
        : had && update.visibility !== undefined ? keptUnder(await readAccessNodes(tx, [pageId]), pageId, visibility, ownAccess, await this.libraryVisibility(tx)) : had;
      // To put a page back with what is above it, and nothing else, is for all of them.
      const includes = stated ?? (update.ownAccess === false && update.visibility === undefined);
      const listed = update.listed ?? before.listed;
      const write = async () => {
        await tx.query(
          'UPDATE pages SET visibility = $2, visibility_under = $3, own_access = $4, listed = $5 WHERE id = $1',
          [pageId, visibility, under, ownAccess, listed],
        );
        if (update.underForAll !== undefined) await tx.query('UPDATE page_acl SET under = CASE WHEN $2 THEN level END WHERE page_id = $1', [pageId, update.underForAll]);
      };
      const audience = update.underForAll !== undefined || visibility !== before.visibility || under !== before.visibility_under || ownAccess !== before.own_access;
      if (audience) await this.changeSharingTx(tx, pageId, opts.by, includes, write);
      else if (listed !== before.listed) await write();
      return audience || listed !== before.listed;
    });
    if (changed) this.bumpAccess(); // audience or discovery flip invalidates stream gates (UP-1 / Collab T1)
    return changed !== null;
  }

  /** A page's raw agent-edits policy (AGED-1; `inherit` not yet resolved against the
   *  instance mode), or `null` when the page doesn't exist. */
  async getPageAgentEdits(pageId: string): Promise<AgentEditsPolicy | null> {
    const rows = await this.db.query<{agent_edits: string}>(
      'SELECT agent_edits FROM pages WHERE id = $1',
      [pageId],
    );
    return rows.length > 0 ? (rows[0].agent_edits as AgentEditsPolicy) : null;
  }

  /** How agents may change a page now, with the library's and its database's settings applied.
   *  A page that isn't there yet follows the library. */
  async effectiveAgentEdits(pageId: string): Promise<AgentEditsMode> {
    // By the answer, not by `pageId`: the database takes an id in more than one spelling.
    const [mode] = (await this.agentEditModes(this.db, [pageId])).values();
    return mode ?? resolveAgentEdits('inherit', (await this.getInstanceConfig()).agentEdits);
  }

  /** Set a page's agent-edits policy (AGED-1). Returns `false` when the page is
   *  missing. Like {@link setPageVisibility}, deliberately does NOT touch
   *  `updated_at`: the policy is an access attribute, not document content, so it
   *  must not look like an edit to the mirror/mtimes. Enum-validated by the route;
   *  callers must pass a valid {@link AgentEditsPolicy}. */
  async setPageAgentEdits(pageId: string, policy: AgentEditsPolicy): Promise<boolean> {
    return this.pageWriteTx(async (tx) => {
      await this.assertPageLiveTx(tx, pageId);
      const rows = await tx.query(
        'UPDATE pages SET agent_edits = $2 WHERE id = $1 RETURNING id',
        [pageId, policy],
      );
      return rows.length > 0;
    });
  }

  /** Every ACL grant on a page (OB-182 §2.3), oldest first. */
  async getPageAcl(pageId: string): Promise<PageAcl[]> {
    const rows = await this.db.query<AclRow>(
      `SELECT ${ACL_COLS} FROM page_acl WHERE page_id = $1 ORDER BY created_at ASC`,
      [pageId],
    );
    return rows.map(aclFromRow);
  }

  // Library-wide readers for Settings → Access. Trashed pages are included: their
  // grants stay in place and apply again when the page is restored.

  /** What the summary says about people and pages, without forms and agent tokens. */
  async libraryAccess(): Promise<Omit<AccessSummary, 'forms' | 'agents'>> {
    const [config, members] = await Promise.all([this.getInstanceConfig(), this.listMembers()]);
    return {
      ownerSubject: config.ownerSubject ?? null,
      guestAccess: config.guestAccess,
      defaultVisibility: config.defaultVisibility ?? 'members',
      trustedIssuers: config.trustedIssuers.map((i) => i.issuer),
      emailAuthority: config.emailAuthority ?? null,
      members,
      membersFollowLibrary: config.libraryBinding !== undefined,
      ...await this.librarySharing(config.defaultVisibility ?? 'members'),
    };
  }

  /** Every page shared with a person, every one whose own setting opens it beyond the
   *  roster, and how many pages keep visitors out who aren't signed in. */
  private async librarySharing(library: EffectiveVisibility): Promise<Pick<AccessSummary, 'pageGrants' | 'openPages' | 'closedPages' | 'pagesBy' | 'accessVersion'>> {
    // Rows go where the page with their database goes. Read first: a database that moves right
    // after it is then in the counts, and not yet in the version.
    const databases = await this.db.query<{id: string; page_id: string}>('SELECT id, page_id FROM databases ORDER BY id');
    const [grants, open, nodes] = await Promise.all([
      this.db.query<AclRow & PageRefRow>(
        `SELECT a.*, ${PAGE_REF_COLS} FROM page_acl a JOIN pages p ON p.id = a.page_id ORDER BY lower(p.name), p.id, a.created_at`,
      ),
      this.db.query<PageRefRow & {visibility: AccessOpenPage['visibility']; listed: boolean}>(
        `SELECT p.visibility, p.listed, ${PAGE_REF_COLS} FROM pages p
         WHERE p.visibility IN ('public', 'authenticated') ORDER BY lower(p.name), p.id`,
      ),
      readAccessNodes(this.db, null),
    ]);
    const person = (from: string, {subject, email}: {subject?: string | null; email?: string | null}): string => `${from} ${subject ?? email}`;
    const opened = new Map<string, {pages: number; rows: number}>();
    const count = (at: string, row: boolean): void => {
      const n = opened.get(at) ?? {pages: 0, rows: 0};
      n[row ? 'rows' : 'pages'] += 1;
      opened.set(at, n);
    };
    const opens = (at: string) => opened.get(at) ?? {pages: 0, rows: 0};
    const access = foldAccess(nodes, library);
    let closedPages = 0;
    const none = () => ({pages: 0, rows: 0});
    const pagesBy = {usual: none(), restricted: none(), members: none(), authenticated: none(), public: none()};
    for (const node of nodes.values()) {
      if (node.trashed) continue;
      const now = access(node.id)!;
      pagesBy[now.from ? now.visibility : 'usual'][node.row ? 'rows' : 'pages'] += 1;
      if (now.from && now.visibility !== 'public') closedPages += 1;
      if (now.from && now.from !== node.id) count(now.from, node.row);
      for (const {from, grant} of now.grants) if (from !== node.id) count(person(from, grant), node.row);
    }
    return {
      pageGrants: grants.map((row) => ({...aclFromRow(row), page: pageRefFromRow(row), ...opens(person(row.page_id, row))})),
      openPages: open.map((row) => ({page: pageRefFromRow(row), visibility: row.visibility, listed: row.listed, ...opens(row.ref_id)})),
      closedPages,
      pagesBy,
      accessVersion: await versionOf(library, databases, nodes),
    };
  }

  /** Every page that lets agents change it without review. */
  async listDirectEditPages(): Promise<AccessPageRef[]> {
    const rows = await this.db.query<PageRefRow>(
      `SELECT ${PAGE_REF_COLS} FROM pages p WHERE p.agent_edits = 'direct' ORDER BY lower(p.name), p.id`,
    );
    return rows.map(pageRefFromRow);
  }

  /**
   * Pages that may have a working form: those with a database, and either a
   * published form view or a form block. The database looks for the block itself, at
   * any depth, so that the other pages' content is never loaded.
   */
  async listFormHosts(): Promise<Array<{
    page: AccessPageRef;
    data: PageSnapshot;
    database: StoredDatabase;
    publishedViewIds: string[];
  }>> {
    const rows = await this.db.query<PageRefRow & {data: PageRow['data'] | null; database: DatabaseRowRecord; view_ids: string[] | null}>(
      `SELECT ${PAGE_REF_COLS}, CASE WHEN h.block THEN p.data END AS data, to_jsonb(d) AS database, h.view_ids
       FROM databases d JOIN pages p ON p.id = d.page_id CROSS JOIN LATERAL (SELECT
         p.data @? '$.blockdoc.blocks.** ? (@.type == "form")' AS block,
         (SELECT array_agg(f.view_id ORDER BY f.created_at) FROM database_form_capabilities f
          WHERE f.database_id = d.id) AS view_ids
         OFFSET 0) h
       WHERE h.block OR h.view_ids IS NOT NULL ORDER BY lower(p.name), p.id`,
    );
    return rows.map((row) => ({
      page: pageRefFromRow(row),
      data: parseSnapshot(row.data ?? null),
      database: databaseFromRow(row.database),
      publishedViewIds: row.view_ids ?? [],
    }));
  }

  /**
   * Upsert a per-page ACL grant (OB-182 §2.3). Exactly one grantee key — `subject`
   * XOR `email`; an email grant pins the `issuer` (defaults to the instance's
   * `emailAuthority`, B1). `page_acl` is PK-less, so the grant is keyed on
   * `(page_id, subject)` or `(page_id, lower(email))` [Quinn]: any existing grant
   * for that key is replaced (delete-then-insert in one transaction).
   *
   * With `under`, the pages under this one are shared along with it, and `by` has to be
   * able to change every one of them.
   */
  async setPageAcl(pageId: string, grant: AclGrantInput, by?: Principal): Promise<PageAcl> {
    pageId = plainId(pageId);
    const email = normalizeEmail(grant.email);
    const subject = grant.subject ?? null;
    if (!subject === !email) {
      throw new Error('a page ACL grant needs exactly one of subject or email');
    }
    const issuer = email
      ? (grant.issuer ?? (await this.getInstanceConfig()).emailAuthority ?? DEFAULT_ACCOUNT_URL)
      : null;
    if (grant.under && await this.isLedgerPage(pageId)) throw new LedgerError('managed', 'the ledger is shared page by page');
    return this.pageWriteTx(async (tx) => {
      await lockAccessTree(tx);
      await this.requireStillWriteTx(tx, pageId, by);
      await this.assertPageLiveTx(tx, pageId);
      const key = subject ? 'subject = $2' : 'lower(email) = $2';
      const [had] = await tx.query<{level: AclLevel; under: AclLevel | null}>(`SELECT level, under FROM page_acl WHERE page_id = $1 AND ${key}`, [pageId, subject ?? email]);
      // Left out, the person can do no more on the pages under this one than before.
      const under = grant.under === undefined ? had?.under && lowerLevel(lowerLevel(had.under, had.level), grant.level) : grant.under ? grant.level : null;
      const replace = async (): Promise<PageAcl> => {
        await tx.query(`DELETE FROM page_acl WHERE page_id = $1 AND ${key}`, [pageId, subject ?? email]);
        const rows = await tx.query<AclRow>(
          `INSERT INTO page_acl (page_id, subject, email, issuer, level, invited_by, under)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING ${ACL_COLS}`,
          [pageId, subject, email, issuer, grant.level, grant.invitedBy ?? null, under ?? null],
        );
        return aclFromRow(rows[0]);
      };
      return under ? this.changeSharingTx(tx, pageId, by, !!grant.under, replace) : replace();
    }).then(async (acl) => {
      this.bumpAccess(); // a new per-page grant changes read decisions (Collab T1)
      // LGR-3 F3: sharing the ledger is permitted (ACL grants are the sanctioned
      // route — unlike a visibility flip, a grant names its grantee) but it is
      // never silent: who was given what, on which ledger page, is audited.
      if (await this.isLedgerPage(pageId)) {
        await this.ledger.recordAclChange('grant', pageId, {
          subject: acl.subject ?? null,
          email: acl.email ?? null,
          level: acl.level,
        });
      }
      return acl;
    });
  }

  /**
   * Refuse, as when the request came in, somebody who may no longer change the page. For
   * changes to who can open a page, asked once it is their turn: they may have waited for
   * long. What the answer depends on holds still until the change is stored.
   */
  private async requireStillWriteTx(tx: Db, pageId: string, by?: Principal): Promise<void> {
    if (!by) return;
    const store = await this.asOfNowTx(tx, by);
    requireDecision('write', await store.decidePageAccess(by, pageId));
  }

  /** The same for somebody who adds a page to the library. */
  private async requireStillCreateTx(tx: Db, by?: Principal): Promise<void> {
    if (!by) return;
    const store = await this.asOfNowTx(tx, by);
    if (!(await store.decideCreateAccess(by)).canWrite) throw new HTTPException(403, {message: NO_CREATE});
  }

  /** Holds still what decides about somebody, and refuses an agent whose token has ended. */
  private async asOfNowTx(tx: Db, by: Principal): Promise<PageStore> {
    const store = new PageStore(tx);
    if (by.verifiedVia === 'device') await store.devices.holdOwner(tx);
    else await tx.query('SELECT 1 FROM settings WHERE key = \'instance\' FOR SHARE');
    await tx.query('SELECT 1 FROM members WHERE subject = $1 ORDER BY id FOR SHARE', [by.subject]);
    if (by.verifiedVia === 'pat' && by.assertion?.kid) await store.requireAgentToken(by.assertion.kid);
    if (by.verifiedVia === 'device') await store.devices.hold(tx, by);
    return store;
  }

  /** Change how a page is shared, and refuse if that includes or opens a page under it that
   *  `by` can't change. */
  private async changeSharingTx<T>(tx: Db, pageId: string, by: Principal | undefined, includes: boolean, change: () => Promise<T>): Promise<T> {
    let result!: T;
    const affected = await changeSharing(tx, pageId, await this.libraryVisibility(tx), includes, async () => {result = await change();});
    if (by && affected.access.size) {
      const can = await this.accessCheck(tx, by, affected);
      if (![...affected.access.keys()].every((id) => can(id).canWrite)) {
        throw new HTTPException(403, {message: 'only someone who can change every page under this one can share them with it'});
      }
    }
    return result;
  }

  private async withoutBeingAddedTx(tx: Db): Promise<Anyway> {
    const {ownerSubject} = await new PageStore(tx).getInstanceConfig();
    const roles = new Map((await tx.query<{subject: string; role: string}>('SELECT subject, role FROM members WHERE status = \'active\' AND subject IS NOT NULL')).map(({subject, role}) => [subject, role]));
    return ({subject}, setting) => {
      const role = subject === ownerSubject ? 'admin' : subject && roles.get(subject);
      return role === 'admin' ? 'write' : opensToVisitors(setting) || (role && setting === 'members') ? 'read' : null;
    };
  }

  /** What sharing a page with those under it takes in, and who reaches it from above. */
  async pageSharing(pageId: string, principal: Principal): Promise<PageSharing> {
    pageId = plainId(pageId);
    const {library, within, check, forms, anyway} = await dependencyTransaction(this.db, async (tx) => {
      const library = await this.libraryVisibility(tx);
      const within = await accessWithin(tx, [pageId], library);
      // Few pages have any, so all of them.
      const forms = await tx.query<{page_id: string; forms: number | string}>('SELECT d.page_id, count(*) AS forms FROM database_form_capabilities f JOIN databases d ON d.id = f.database_id GROUP BY d.page_id');
      return {library, within, check: await this.accessCheck(tx, principal, within), forms: new Map(forms.map((row) => [row.page_id, Number(row.forms)])), anyway: await this.withoutBeingAddedTx(tx)};
    });
    // All is read. Under thousands of pages the rest takes a while too, so let others go first,
    // and in between.
    const others = () => new Promise((resolve) => setTimeout(resolve, 0));
    await others();
    const {nodes} = within;
    const page = nodes.get(pageId)!;
    const today = perKey((id: string) => check(id));
    const can: typeof check = (id, then) => (then ? check(id, then) : today(id));
    // What anybody was added to above is for those to know who manage that page.
    const {above, shown, more, reachers} = addedAbove(nodes, pageId, library, (id) => can(id).canWrite);
    const after = underAfter(nodes, pageId, library, (id) => can(id).canRead);
    const reads = (id: string, then?: Parameters<typeof can>[1]) => can(id, then).canRead;
    const setting = settingsTried(within, pageId, library);
    const stop = stopEnds(within, pageId, library, reads, reachers, anyway, forms);
    await others();
    const lose = othersLose(within, pageId, library, reads, anyway, setting);
    await others();
    const under = childrenOf(nodes);
    return {
      people: sharingUnder(nodes, pageId, library, 'people', can, under),
      visibility: sharingUnder(nodes, pageId, library, 'visibility', can, under),
      keeps: keptAlone(within, pageId, library, reads, setting),
      ...(after ? {underAfter: after} : {}),
      ...(stop ? {stop} : {}),
      ...(Object.keys(lose).length ? {othersLose: lose} : {}),
      above: standsAlone(page) ? [] : shown,
      moreAbove: standsAlone(page) ? 0 : more,
      // One that is closed and also kept separate would still be kept separate without its setting.
      ...(!above.length ? {} : page.visibility === 'restricted' ? page.ownAccess ? {} : {wouldReach: reachers} : page.ownAccess ? {apartFrom: reachers} : {}),
    };
  }

  /**
   * End all that a page is shared with, at once: see {@link unshared}. `false` when there is no
   * such page. As with any change to its sharing, no page under it opens to anybody new.
   */
  async stopSharing(pageId: string, by?: Principal): Promise<boolean> {
    pageId = plainId(pageId);
    const removed = await this.pageWriteTx(async (tx) => {
      await lockAccessTree(tx);
      await this.requireStillWriteTx(tx, pageId, by);
      await this.assertPageLiveTx(tx, pageId);
      const nodes = await readAccessNodes(tx, [pageId]);
      if (!nodes.has(pageId)) return null;
      const {visibility, visibilityUnder, ownAccess} = unshared(nodes, pageId, await this.libraryVisibility(tx));
      return this.changeSharingTx(tx, pageId, by, false, async () => {
        await tx.query('UPDATE pages SET visibility = $2, visibility_under = $3, own_access = $4 WHERE id = $1', [pageId, visibility, visibilityUnder, ownAccess]);
        return tx.query<{subject: string | null; email: string | null}>('DELETE FROM page_acl WHERE page_id = $1 RETURNING subject, email', [pageId]);
      });
    });
    if (!removed) return false;
    this.bumpAccess();
    if (removed.length && await this.isLedgerPage(pageId)) {
      for (const {subject, email} of removed) await this.ledger.recordAclChange('revoke', pageId, {subject, email, level: null});
    }
    return true;
  }

  /** Remove a per-page ACL grant, keyed on `(page_id, subject)` or
   *  `(page_id, lower(email))` [Quinn]. */
  async removePageAcl(pageId: string, key: AclKey, by?: Principal): Promise<boolean> {
    pageId = plainId(pageId);
    const rows = await this.pageWriteTx(async (tx) => {
      await lockAccessTree(tx);
      await this.requireStillWriteTx(tx, pageId, by);
      await this.assertPageLiveTx(tx, pageId);
      return 'subject' in key
        ? await tx.query('DELETE FROM page_acl WHERE page_id = $1 AND subject = $2 RETURNING page_id', [
          pageId,
          key.subject,
        ])
        : await tx.query(
          'DELETE FROM page_acl WHERE page_id = $1 AND lower(email) = $2 RETURNING page_id',
          [pageId, normalizeEmail(key.email)],
        );
    });
    if (rows.length > 0) this.bumpAccess(); // a revoked grant removes read access (Collab T1)
    // LGR-3 F3: a revoked ledger grant is audited exactly like the grant was.
    if (rows.length > 0 && (await this.isLedgerPage(pageId))) {
      await this.ledger.recordAclChange('revoke', pageId, {
        subject: 'subject' in key ? key.subject : null,
        email: 'email' in key ? normalizeEmail(key.email) : null,
        level: null,
      });
    }
    return rows.length > 0;
  }

  /**
   * The invite-claim rewrite (OB-182 §4.3 step 3) — the storage primitive that
   * binds an email persona to the now-signed-in subject. MANDATORY (N10): once a
   * principal presents an authoritative persona JWS, every `invited` roster row
   * and every `email` ACL grant under the same pinned issuer is rewritten to be
   * subject-keyed, so all future lookups go by subject and a later email change
   * can never silently re-open access. Runs in one transaction:
   *  - `members`: bind `subject` + flip `status` `'invited'→'active'` (email kept).
   *  - `page_acl`: rewrite to `subject`, clearing `email`/`issuer` — first dropping
   *    any email grant that would collide with an existing subject grant on the
   *    same page (the `(page_id, subject)` unique index).
   * A no-op for a non-authoritative principal. Returns the rows touched.
   *
   * Note: *triggering* this on sign-in / per request is enforcement wiring — left
   * to OB-190/191; this method is the complete, reusable storage operation.
   */
  async claimMemberships(principal: Principal): Promise<{members: number; acls: number}> {
    const config = await this.getInstanceConfig();
    if (!isEmailAuthoritative(principal, config) || !principal.email || !config.emailAuthority) {
      return {members: 0, acls: 0};
    }
    const email = principal.email.toLowerCase();
    const authority = config.emailAuthority;
    const subject = principal.subject;
    return this.db.begin(async (tx) => {
      const members = await tx.query(
        `UPDATE members SET subject = $1, status = 'active'
          WHERE status = 'invited' AND subject IS NULL AND lower(email) = $2 AND issuer = $3
          RETURNING id`,
        [subject, email, authority],
      );
      // Somebody added twice, by account and by address, keeps the most of both.
      const merged = await tx.query(
        `UPDATE page_acl s SET level = GREATEST(s.level, pa.level), under = GREATEST(s.under, pa.under)
           FROM page_acl pa
          WHERE s.subject = $3 AND pa.page_id = s.page_id AND lower(pa.email) = $1 AND pa.issuer = $2
            AND (pa.level > s.level OR pa.under IS NOT NULL)
          RETURNING s.page_id`,
        [email, authority, subject],
      );
      const joined = await tx.query(
        `DELETE FROM page_acl pa
          WHERE pa.email IS NOT NULL AND lower(pa.email) = $1 AND pa.issuer = $2
            AND EXISTS (SELECT 1 FROM page_acl s WHERE s.page_id = pa.page_id AND s.subject = $3)
          RETURNING pa.page_id`,
        [email, authority, subject],
      );
      const acls = await tx.query(
        `UPDATE page_acl SET subject = $1, email = NULL, issuer = NULL
          WHERE email IS NOT NULL AND lower(email) = $2 AND issuer = $3
          RETURNING page_id`,
        [subject, email, authority],
      );
      // A claim re-keys invited grants to the now-signed-in subject — its access
      // is live this same request, so invalidate the live read-gate cache too.
      if (members.length > 0 || acls.length > 0 || merged.length > 0 || joined.length > 0) {
        await claimDevices(tx, principal, email, authority);
        this.bumpAccess();
      }
      return {members: members.length, acls: acls.length};
    });
  }

  // ── Access enforcement: AccessCtx build + default-deny reads (OB-190) ─────────
  //
  // The request → `authorize()` wiring (contract §1.4). The pure decision lives in
  // the SDK; this layer composes its inputs from storage — the active-persona role
  // (ONLY ever via {@link resolveMemberRole}, jws-gated + authority-pinned, S3/N8),
  // the post-`inherit` effective visibility (inherit→default + db-row→host page,
  // N9; the ancestor PARENT walk is OB-207, deliberately NOT here), and the
  // email-authority gate — then calls `authorize`. The `…For` reads are
  // **default-deny by construction**: a route that forgets to gate still gets only
  // what the caller may read.

  /**
   * Resolve the page-INDEPENDENT inputs to a decision once (config, the principal's
   * role, the email-authority gate) so a list/stream pass evaluates many pages
   * against one roster lookup. `role` is sourced **only** from
   * {@link resolveMemberRole} (single producer — no alternate role path, N8).
   */
  async accessBase(principal: Principal, cfg?: InstanceConfig): Promise<AccessBase> {
    const full = cfg ?? (await this.getInstanceConfig());
    const device = principal.verifiedVia === 'device' ? await this.devices.now(principal, full) : undefined;
    const role = device ? device.role : await this.resolveMemberRole(principal, full);
    return {
      full,
      role,
      ...(device === undefined ? {} : {device: device?.use ?? null}),
      config: {
        guestAccess: full.guestAccess,
        ownerSubject: full.ownerSubject,
        defaultVisibility: full.defaultVisibility,
        emailAuthority: full.emailAuthority,
      },
      emailIsAuthoritative: device ? device.emailCounts : isEmailAuthoritative(principal, full),
    };
  }

  /**
   * The full {@link authorize} decision for a principal on one page. `exists` is
   * false when the page row is gone (caller maps to 404 / hide-existence). Pass a
   * shared {@link AccessBase} to amortise the roster lookup across a batch.
   *
   * A page in the trash is no longer open to its public, only to those with access of their
   * own ({@link hasOwnAccess}). `evenInTrash` decides as if it were not in the trash.
   */
  async decidePageAccess(
    principal: Principal,
    pageId: string,
    base?: AccessBase,
    evenInTrash = false,
  ): Promise<{decision: Decision; exists: boolean; listed: boolean}> {
    const nodes = await readAccessNodes(this.db, [pageId], principal).catch((error: unknown): AccessNodes => {
      if (isNoId(error)) return new Map();
      throw error;
    });
    const node = nodes.get(plainId(pageId));
    if (!node) {
      return {decision: {canRead: false, canWrite: false, reason: 'no-page'}, exists: false, listed: false};
    }
    const b = base ?? (await this.accessBase(principal));
    const access = foldAccess(nodes, b.full.defaultVisibility ?? 'members')(node.id)!;
    return {decision: this.decide(principal, node, access, b, evenInTrash), exists: true, listed: node.listed};
  }

  /** `authorize()` on a page whose access is worked out: `inherit` resolved, and the people
   *  added to pages above counted in. */
  private decide(principal: Principal, node: StoredAccessNode, access: PageAccess, base: AccessBase, evenInTrash = false): Decision {
    const decision = authorize(
      principal,
      {visibility: node.visibility, acl: access.grants.map(({grant}) => grant)},
      {config: base.config, role: base.role, effectiveVisibility: access.visibility, emailIsAuthoritative: base.emailIsAuthoritative, device: base.device},
    );
    return node.trashed && !evenInTrash && !hasOwnAccess(decision) ? {canRead: false, canWrite: false, reason: 'in-trash'} : decision;
  }

  /** Which of these pages the principal may read. Reads them, and all above them, at once. */
  private async readableAmong(principal: Principal, ids: string[], base: AccessBase): Promise<Set<string>> {
    const nodes = await readAccessNodes(this.db, ids, principal);
    const access = foldAccess(nodes, base.full.defaultVisibility ?? 'members');
    return new Set(ids.filter((id) => {
      const node = nodes.get(id);
      return node && this.decide(principal, node, access(id)!, base).canRead;
    }));
  }

  /** Whether somebody sees the comments and suggestions on a page: see {@link hasOwnAccess}. */
  async canSeeReview(principal: Principal, pageId: string, base?: AccessBase): Promise<boolean> {
    const {decision, exists} = await this.decidePageAccess(principal, pageId, base);
    return exists && decision.canRead && hasOwnAccess(decision);
  }

  /**
   * Which of these accounts belong here now ({@link AuthoredIdentity.authorMember}): the owner,
   * members, and those the page is shared with, by the same rule as {@link canSeeReview}. A page
   * can be shared with an email address, which is compared by its key. For an entry from before
   * there were keys, that leaves open whether it was one of those.
   */
  private async membersAmong(pageId: string, accounts: Array<Account | null>): Promise<(account: Account | null) => boolean | undefined> {
    const signedIn = accounts.filter((one): one is Account => one?.via === 'jws' || one?.via === 'pat' || one?.via === 'device');
    const config = await this.getInstanceConfig();
    if (config.ownerSubject == null) return () => undefined;
    const key = ({subject, emailKey}: Account): string => JSON.stringify([subject, emailKey ?? null]);
    const known = new Map<string, boolean | undefined>();
    if (signedIn.length > 0) {
      // Also those invited by an address, whichever one they write with.
      const members = new Set((await this.db.query<{subject: string}>(
        'SELECT subject FROM members WHERE status = \'active\' AND subject = ANY($1)', [signedIn.map(({subject}) => subject)],
      )).map(({subject}) => subject));
      const shares = new Map<string, string>();
      // The same for all of them. None has a role: that is only for members.
      const base = await this.accessBase(guestPrincipal(), config);
      const nodes = await readAccessNodes(this.db, [pageId]);
      const node = nodes.get(plainId(pageId));
      // Also those who have it from a page above.
      const access = node && foldAccess(nodes, base.full.defaultVisibility ?? 'members')(node.id)!;
      for (const {grant: {email, issuer}} of access?.grants ?? []) if (email && issuer) shares.set(await emailKeyOf(email, issuer), email);
      for (const account of signedIn) {
        if (known.has(key(account))) continue;
        const {subject, issuer, emailKey} = account;
        const email = emailKey ? shares.get(emailKey) : undefined;
        const principal: Principal = {kind: 'user', subject, issuer, name: '', verifiedVia: 'jws', ...(email ? {email} : {})};
        const own = members.has(subject) || (!!node && !!access && hasOwnAccess(
          this.decide(principal, node, access, {...base, emailIsAuthoritative: isEmailAuthoritative(principal, config)}, true)));
        known.set(key(account), own || (emailKey == null && shares.size > 0 ? undefined : false));
      }
    }
    return (account) => {
      if (account?.via === 'local') return true;
      if (isVisitor(account?.via, account?.subject)) return false;
      return account ? known.get(key(account)) : undefined;
    };
  }

  /**
   * The write decision for CREATING a brand-new top-level page (no row to gate
   * yet): `authorize` against a synthetic page at the instance default scope with
   * no ACL — so only local-owner / owner / admin may create on a claimed instance
   * (a viewer / jws non-member / guest gets `canWrite:false`). Parent-derived
   * create rights are an OB-207 refinement.
   */
  async decideCreateAccess(principal: Principal, base?: AccessBase): Promise<Decision> {
    const b = base ?? (await this.accessBase(principal));
    const effectiveVisibility = (b.full.defaultVisibility ?? 'members') as EffectiveVisibility;
    return authorize(
      principal,
      {visibility: 'inherit', acl: []},
      {config: b.config, role: b.role, effectiveVisibility, emailIsAuthoritative: b.emailIsAuthoritative, device: b.device},
    );
  }

  /**
   * Page-independent read fast-path: `true` ⇒ the principal reads every page,
   * `false` ⇒ none, `null` ⇒ decide per page. Covers exactly the rungs of
   * `authorize` that don't look at the page (rule-0 unclaimed short-circuit,
   * local-owner, owner, admin); ACL + visibility scope stay per-page.
   */
  private blanketRead(principal: Principal, base: AccessBase): boolean | null {
    const {config} = base;
    if (principal.verifiedVia === 'device') return !base.device || config.ownerSubject === undefined ? false : base.device === 'me' || base.role === 'admin' || null;
    // A PAT rides the same page-independent rungs `authorize()` grants it: the
    // unclaimed rule-0 short-circuit (privileged), and — when bound to the owner
    // subject — the owner rung. Kept in lock-step with authorize's rule-0
    // `privileged = isJws || isLocal || isPat` and its owner check
    // `(isJws || isPat) && subject===ownerSubject`, so this fast-path never diverges
    // from the per-page decision (e.g. a PAT on an unclaimed `guestAccess='off'`
    // instance: authorize grants via rule 0, so blanketRead must too).
    const privileged =
      principal.verifiedVia === 'jws' ||
      principal.verifiedVia === 'local' ||
      principal.verifiedVia === 'pat';
    if (config.ownerSubject === undefined) return config.guestAccess !== 'off' || privileged;
    if (principal.verifiedVia === 'local') return true;
    if (
      (principal.verifiedVia === 'jws' || principal.verifiedVia === 'pat') &&
      principal.subject === config.ownerSubject
    ) {
      return true;
    }
    if (base.role === 'admin') return true;
    return null;
  }

  /** Whether this principal is exempt from the per-page discovery flag. This is
   * deliberately narrower than {@link blanketRead}: an unclaimed/blanket guest
   * can read every page directly but is not an owner or admin and therefore must
   * still have unlisted pages removed from every enumeration. */
  private listingPrivileged(principal: Principal, base: AccessBase): boolean {
    if (principal.verifiedVia === 'local') return true;
    if (principal.verifiedVia === 'device') return !!base.device && (base.device === 'me' || base.role === 'admin');
    if (
      (principal.verifiedVia === 'jws' || principal.verifiedVia === 'pat') &&
      principal.subject === base.config.ownerSubject
    ) {
      return true;
    }
    return base.role === 'admin';
  }

  /** Public batch/route seam for deciding whether an unlisted page may be
   * enumerated for this principal. */
  async canListUnlisted(principal: Principal, base?: AccessBase): Promise<boolean> {
    const b = base ?? (await this.accessBase(principal));
    return this.listingPrivileged(principal, b);
  }

  /**
   * The page-independent read decision for a whole-library read, or `null` when
   * it must be resolved per page. A thin PUBLIC seam over {@link blanketRead} —
   * the page-graph route uses it exactly like {@link filterReadablePages}'s fast
   * path: `true` ⇒ the whole library is readable (owner/admin/blanket-guest) so
   * the graph builder can skip the per-page predicate; `false` ⇒ nothing is
   * readable so return an empty graph; `null` ⇒ thread `canReadPage` per node.
   */
  async blanketReadDecision(principal: Principal, base?: AccessBase): Promise<boolean | null> {
    const b = base ?? (await this.accessBase(principal));
    return this.blanketRead(principal, b);
  }

  /** May the principal read this page? (existence-aware: a missing page ⇒ false). */
  async canReadPage(principal: Principal, pageId: string, base?: AccessBase): Promise<boolean> {
    const {decision, exists} = await this.decidePageAccess(principal, pageId, base);
    return exists && decision.canRead;
  }

  /** May the principal discover this page in an enumeration? Direct reads do not
   * use this gate: an unlisted page remains openable when its visibility/ACL
   * authorizes the caller. */
  async canListPage(principal: Principal, pageId: string, base?: AccessBase, evenInTrash = false): Promise<boolean> {
    const b = base ?? (await this.accessBase(principal));
    const {decision, exists, listed} = await this.decidePageAccess(principal, pageId, b, evenInTrash);
    return exists && decision.canRead && (listed || this.listingPrivileged(principal, b));
  }

  /**
   * Every live page for which {@link canListPage} says yes, or `null` when that is
   * all of them. For work over the whole library, such as search, which has to know
   * the pages before it counts or ranks anything. Two queries, however many pages.
   */
  async listablePageIds(principal: Principal, base?: AccessBase): Promise<ReadonlySet<string> | null> {
    const b = base ?? (await this.accessBase(principal));
    const all = this.listingPrivileged(principal, b);
    const blanket = this.blanketRead(principal, b);
    if (blanket === false) return new Set();
    if (blanket && all) return null;
    if (blanket) {
      return new Set((await this.db.query<{id: string}>('SELECT id FROM pages WHERE deleted_at IS NULL AND listed = TRUE')).map(({id}) => id));
    }
    const nodes = await readAccessNodes(this.db, null, principal);
    const access = foldAccess(nodes, b.full.defaultVisibility ?? 'members');
    // Without a share, a page's scope decides alone.
    const byScope = new Map<EffectiveVisibility, boolean>();
    const ids = new Set<string>();
    for (const node of nodes.values()) {
      if (node.trashed || (!all && !node.listed)) continue;
      const own = access(node.id)!;
      let readable = own.grants.length ? undefined : byScope.get(own.visibility);
      if (readable === undefined) {
        readable = this.decide(principal, node, own, b).canRead;
        if (!own.grants.length) byScope.set(own.visibility, readable);
      }
      if (readable) ids.add(node.id);
    }
    return ids;
  }

  /** May the principal read this database? Inherits its HOST PAGE's read decision. */
  async canReadDatabase(principal: Principal, databaseId: string, base?: AccessBase): Promise<boolean> {
    const db = await this.getDatabase(databaseId);
    if (!db) return false;
    return this.canReadPage(principal, db.pageId, base);
  }

  /** Filter a page-meta list to the readable + discoverable subset
   * (default-deny). The listed predicate MUST run before the blanket-read fast
   * path: a blanket guest reads direct URLs but is not allowed to enumerate
   * unlisted pages. */
  async filterReadablePages(principal: Principal, metas: PageMeta[], base?: AccessBase): Promise<PageMeta[]> {
    if (metas.length === 0) return metas;
    const b = base ?? (await this.accessBase(principal));
    const discoverable = this.listingPrivileged(principal, b)
      ? metas
      : metas.filter((meta) => meta.listed === true);
    if (discoverable.length === 0) return discoverable;
    const blanket = this.blanketRead(principal, b);
    if (blanket !== null) return blanket ? discoverable : [];
    const readable = await this.readableAmong(principal, discoverable.map((meta) => meta.id), b);
    return discoverable.filter((meta) => readable.has(meta.id));
  }

  /** The trash, without the pages that somebody could read only while they were public. */
  async listTrashFor(principal: Principal): Promise<PageMeta[]> {
    const base = await this.accessBase(principal);
    const metas = await this.listTrash();
    if (this.listingPrivileged(principal, base)) return metas;
    const out: PageMeta[] = [];
    for (const meta of metas) {
      if (await this.canListPage(principal, meta.id, base)) out.push(meta);
    }
    return out;
  }

  /** The live page list, filtered to what the principal may read. */
  async listPagesFor(principal: Principal): Promise<PageMeta[]> {
    return this.filterReadablePages(principal, await this.listPages());
  }

  /** Filter a database's rows to the readable + discoverable subset
   * (default-deny). A row is a page, so its own visibility/ACL governs —
   * defaulting to the host page (N9) — and its own listed flag is independent. */
  async filterReadableRows(
    principal: Principal,
    rows: DatabaseRow[],
    base?: AccessBase,
  ): Promise<DatabaseRow[]> {
    if (rows.length === 0) return rows;
    const b = base ?? (await this.accessBase(principal));
    let discoverable = rows;
    if (!this.listingPrivileged(principal, b)) {
      const ids = rows.map((row) => row.id);
      const listed = await this.db.query<{id: string}>(
        'SELECT id FROM pages WHERE id = ANY($1) AND listed = TRUE',
        [ids],
      );
      const listedIds = new Set(listed.map((row) => row.id));
      discoverable = rows.filter((row) => listedIds.has(row.id));
    }
    if (discoverable.length === 0) return discoverable;
    const blanket = this.blanketRead(principal, b);
    if (blanket !== null) return blanket ? discoverable : [];
    const readable = await this.readableAmong(principal, discoverable.map((row) => row.id), b);
    return discoverable.filter((row) => readable.has(row.id));
  }

  /** A database's rows, gated on host-page read then filtered per row. */
  async listRowsFor(principal: Principal, databaseId: string): Promise<DatabaseRow[]> {
    const base = await this.accessBase(principal);
    if (!(await this.canReadDatabase(principal, databaseId, base))) return [];
    return this.filterReadableRows(principal, await this.listRows(databaseId), base);
  }

  /** Read-gated single page (live only — a trashed page reads as absent, as today). */
  async getPageFor(principal: Principal, id: string): Promise<StoredPage | null> {
    const {decision, exists} = await this.decidePageAccess(principal, id);
    if (!exists || !decision.canRead) return null;
    return this.getPage(id);
  }

  // ── Assets: content-addressed binary store (OB-ASSETS A1) ────────────────────

  /**
   * Stage one capability-gated form upload in the existing asset store. The asset
   * insert and both storage budgets are one transaction, so a rejected form budget
   * never leaves an untracked blob behind. The returned token, not the content hash,
   * is exposed to the anonymous caller.
   */
  async stageFormUpload(
    bytes: Uint8Array,
    mime: string,
    input: {
      token: string;
      pageId: string;
      formId: string;
      fieldId: string;
      name: string;
      /** F-4 publication binding; null/absent for legacy block forms. */
      capabilityHash?: string | null;
    },
    budgets: {maxFormBytes: number; maxFormStagedBytes: number; maxTotalBytes?: number},
  ): Promise<StagedFormUpload> {
    const assetId = await assetHash(bytes);
    const buf = Buffer.from(bytes);
    return this.pageWriteTx(async (tx) => {
      await this.assertPageLiveTx(tx, input.pageId);
      // Strictly serialize the per-form budget on real Postgres too; unlike the
      // instance's deliberately soft/bounded budget, 50 MiB is a hard form cap.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
        JSON.stringify([input.pageId, input.formId]),
      ]);
      // A form can also own a file that only forms had before: storing it ends their claim.
      const onlyForms = (await tx.query('SELECT 1 FROM form_uploads WHERE asset_id = $1 AND owns_asset FOR UPDATE', [assetId])).length > 0;
      let ownsAsset = false;
      const totalBudget = budgets.maxTotalBytes;
      if (totalBudget != null && totalBudget >= 0) {
        const inserted = await tx.query<{id: string}>(
          `INSERT INTO assets (id, bytes, mime, size)
           SELECT $1, $2, $3, $4
           WHERE EXISTS (SELECT 1 FROM assets WHERE id = $1)
              OR COALESCE((SELECT SUM(size) FROM assets), 0) + $5::bigint <= $6::bigint
           ON CONFLICT (id) DO NOTHING
           RETURNING id`,
          [assetId, buf, mime, bytes.byteLength, bytes.byteLength, totalBudget],
        );
        ownsAsset = inserted.length > 0;
        if (!ownsAsset) {
          const exists = await tx.query<{one: number}>('SELECT 1 AS one FROM assets WHERE id = $1', [assetId]);
          if (exists.length === 0) {
            const [{total}] = await tx.query<{total: string | number}>(
              'SELECT COALESCE(SUM(size), 0) AS total FROM assets',
            );
            throw new AssetBudgetError(Number(total), bytes.byteLength, totalBudget);
          }
        }
      } else {
        const inserted = await tx.query<{id: string}>(
          `INSERT INTO assets (id, bytes, mime, size) VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO NOTHING RETURNING id`,
          [assetId, buf, mime, bytes.byteLength],
        );
        ownsAsset = inserted.length > 0;
      }

      // Count each content-addressed asset once per form, even if a user selects
      // the same bytes twice. Consumed mappings remain until their row is hard-
      // purged, so the budget reflects all form-owned bytes still in retention.
      const staged = await tx.query<{token: string}>(
        `INSERT INTO form_uploads
           (token, asset_id, page_id, form_id, field_id, file_name, owns_asset, capability_hash)
         SELECT $1, $2, $3, $4, $5, $6, $7, $8
         FROM assets candidate
         WHERE candidate.id = $2
           AND (
             EXISTS (
               SELECT 1 FROM form_uploads existing
               WHERE existing.page_id = $3 AND existing.form_id = $4 AND existing.asset_id = $2
             )
             OR COALESCE((
               SELECT SUM(accounted.size) FROM assets accounted
               WHERE EXISTS (
                 SELECT 1 FROM form_uploads existing
                 WHERE existing.page_id = $3
                   AND existing.form_id = $4
                   AND existing.asset_id = accounted.id
               )
             ), 0) + candidate.size <= $9::bigint
           )
           AND (
             EXISTS (
               SELECT 1 FROM form_uploads existing
               WHERE existing.page_id = $3
                 AND existing.form_id = $4
                 AND existing.asset_id = $2
                 AND existing.consumed_by IS NULL
             )
             OR COALESCE((
               SELECT SUM(accounted.size) FROM assets accounted
               WHERE EXISTS (
                 SELECT 1 FROM form_uploads existing
                 WHERE existing.page_id = $3
                   AND existing.form_id = $4
                   AND existing.asset_id = accounted.id
                   AND existing.consumed_by IS NULL
               )
             ), 0) + candidate.size <= $10::bigint
           )
         RETURNING token`,
        [
          input.token,
          assetId,
          input.pageId,
          input.formId,
          input.fieldId,
          input.name,
          ownsAsset || onlyForms,
          input.capabilityHash ?? null,
          budgets.maxFormBytes,
          budgets.maxFormStagedBytes,
        ],
      );
      if (staged.length === 0) {
        const [{durable_total: durableTotal, staged_total: stagedTotal}] = await tx.query<{
          durable_total: string | number;
          staged_total: string | number;
        }>(
          `SELECT
             COALESCE(SUM(accounted.size), 0) AS durable_total,
             COALESCE(SUM(accounted.size) FILTER (WHERE EXISTS (
               SELECT 1 FROM form_uploads staged
               WHERE staged.page_id = $1
                 AND staged.form_id = $2
                 AND staged.asset_id = accounted.id
                 AND staged.consumed_by IS NULL
             )), 0) AS staged_total
           FROM assets accounted
           WHERE EXISTS (
             SELECT 1 FROM form_uploads existing
             WHERE existing.page_id = $1
               AND existing.form_id = $2
               AND existing.asset_id = accounted.id
           )`,
          [input.pageId, input.formId],
        );
        const stagedBytes = Number(stagedTotal);
        if (stagedBytes + bytes.byteLength > budgets.maxFormStagedBytes) {
          throw new FormAssetBudgetError(stagedBytes, bytes.byteLength, budgets.maxFormStagedBytes);
        }
        throw new FormAssetBudgetError(Number(durableTotal), bytes.byteLength, budgets.maxFormBytes);
      }
      // Also those from before: each counts as the form's own again, whichever is left.
      if (onlyForms) await tx.query('UPDATE form_uploads SET owns_asset = TRUE WHERE asset_id = $1 AND NOT owns_asset', [assetId]);
      return {
        token: input.token,
        assetId,
        fieldId: input.fieldId,
        name: input.name,
        size: bytes.byteLength,
        consumedBy: null,
      };
    });
  }

  /**
   * Atomically claim all upload tokens for one submission idempotency key. A retry
   * with the same key sees the same records; a different submission cannot spend
   * them. Field/token mismatches roll the whole claim back and return `null`.
   */
  async claimFormUploads(
    pageId: string,
    formId: string,
    entries: Array<{fieldId: string; tokens: string[]}>,
    idempotencyKey: string,
    ttlMs: number,
    /** F-4 publication binding; null for legacy block forms. */
    capabilityHash: string | null = null,
  ): Promise<StagedFormUpload[] | null> {
    const expected = new Map<string, string>();
    for (const entry of entries) {
      for (const token of entry.tokens) {
        if (expected.has(token)) return null;
        expected.set(token, entry.fieldId);
      }
    }
    const tokens = [...expected.keys()];
    if (tokens.length === 0) return [];
    try {
      return await this.pageWriteTx(async (tx) => {
        await this.assertPageLiveTx(tx, pageId);
        const rows = await tx.query<{
          token: string;
          asset_id: string;
          field_id: string;
          file_name: string;
          size: number | string;
          consumed_by: string | null;
        }>(
          `UPDATE form_uploads uploads
           SET claimed_by = COALESCE(uploads.claimed_by, $4)
           FROM assets
           WHERE uploads.token = ANY($1)
             AND uploads.asset_id = assets.id
             AND uploads.page_id = $2
             AND uploads.form_id = $3
             AND uploads.capability_hash IS NOT DISTINCT FROM $6
             AND (uploads.claimed_by IS NULL OR uploads.claimed_by = $4)
             AND (
               uploads.consumed_by IS NOT NULL
               OR uploads.created_at > now() - ($5::bigint * interval '1 millisecond')
             )
           RETURNING uploads.token, uploads.asset_id, uploads.field_id, uploads.file_name,
             uploads.consumed_by, assets.size`,
          [tokens, pageId, formId, idempotencyKey, Math.max(0, Math.trunc(ttlMs)), capabilityHash],
        );
        if (
          rows.length !== tokens.length
          || rows.some((row) => expected.get(row.token) !== row.field_id)
        ) {
          throw new FormUploadClaimError();
        }
        return rows.map((row) => ({
          token: row.token,
          assetId: row.asset_id,
          fieldId: row.field_id,
          name: row.file_name,
          size: Number(row.size),
          consumedBy: row.consumed_by,
        }));
      });
    } catch (err) {
      if (err instanceof FormUploadClaimError) return null;
      throw err;
    }
  }

  /** Bind claimed upload assets to the created row and make them readable there. */
  async consumeFormUploads(tokens: string[], idempotencyKey: string, rowId: string): Promise<void> {
    if (tokens.length === 0) return;
    await this.pageWriteTx(async (tx) => {
      await this.assertPageLiveTx(tx, rowId);
      const consumed = await tx.query<{asset_id: string}>(
        `UPDATE form_uploads
         SET consumed_by = COALESCE(consumed_by, $3)
         WHERE token = ANY($1)
           AND claimed_by = $2
           AND (consumed_by IS NULL OR consumed_by = $3)
         RETURNING asset_id`,
        [tokens, idempotencyKey, rowId],
      );
      if (consumed.length !== tokens.length) {
        console.warn('OpenBook form upload claim changed before consumption:', {
          expected: tokens.length,
          consumed: consumed.length,
          rowId,
        });
      }
      await tx.query(
        `INSERT INTO asset_refs (asset_id, page_id)
         SELECT DISTINCT asset_id, $2::uuid FROM form_uploads WHERE token = ANY($1)
         ON CONFLICT (asset_id, page_id) DO NOTHING`,
        [tokens, rowId],
      );
    });
  }

  /** Discard unconsumed tokens (honeypot path) and immediately reap blobs this stage created. */
  async discardFormUploads(pageId: string, formId: string, tokens: string[]): Promise<void> {
    if (tokens.length === 0) return;
    await this.db.begin(async (tx) => {
      const removed = await tx.query<{asset_id: string; owns_asset: boolean}>(
        `DELETE FROM form_uploads
         WHERE token = ANY($1) AND page_id = $2 AND form_id = $3 AND consumed_by IS NULL
         RETURNING asset_id, owns_asset`,
        [tokens, pageId, formId],
      );
      const ownedIds = [...new Set(removed.filter((row) => row.owns_asset).map((row) => row.asset_id))];
      await this.deleteFormFiles(tx, ownedIds);
    });
  }

  /** Give up the forms that were never sent, and leave their files to the asset GC. */
  async dropExpiredFormUploads(ttlMs: number, db: Db = this.db): Promise<Array<{asset_id: string; owns_asset: boolean}>> {
    return db.query<{asset_id: string; owns_asset: boolean}>(
      `DELETE FROM form_uploads
       WHERE consumed_by IS NULL
         AND created_at <= now() - ($1::bigint * interval '1 millisecond')
         AND (claimed_by IS NULL OR created_at <= now() - ((2 * $1)::bigint * interval '1 millisecond'))
       RETURNING asset_id, owns_asset`,
      [Math.max(0, Math.trunc(ttlMs))],
    );
  }

  /** {@link dropExpiredFormUploads}, with the files that only those forms had: the 30-minute
   *  sweep of both public form routes, so that visitors can't fill the library for a day. */
  async gcExpiredFormUploads(ttlMs: number): Promise<{reaped: number; bytes: number}> {
    return this.pageWriteTx(async (tx) => {
      const removed = await this.dropExpiredFormUploads(ttlMs, tx);
      const ids = [...new Set(removed.filter((row) => row.owns_asset).map((row) => row.asset_id))];
      const reaped = await this.deleteFormFiles(tx, ids);
      return {
        reaped: reaped.length,
        bytes: reaped.reduce((total, row) => total + Number(row.size), 0),
      };
    });
  }

  /** Delete files that a form owned to the end (`owns_asset`): nobody else ever stored or linked
   *  them (migration 0042), so nothing can show them. A visitor's request can't wait until the
   *  whole library is read for them, as the asset GC does. It gets the others. */
  private async deleteFormFiles(db: Db, ids: string[]): Promise<Array<{id: string; size: number | string}>> {
    if (ids.length === 0) return [];
    return db.query<{id: string; size: number | string}>(
      `DELETE FROM assets asset
       WHERE asset.id = ANY($1)
         AND NOT EXISTS (SELECT 1 FROM form_uploads upload WHERE upload.asset_id = asset.id)
         AND NOT EXISTS (SELECT 1 FROM asset_refs ref WHERE ref.asset_id = asset.id)
       RETURNING asset.id, asset.size`,
      [ids],
    );
  }

  /**
   * Store binary `bytes` under their SHA-256 content hash (dedup: byte-identical
   * uploads collapse to ONE row). Returns the id. `ON CONFLICT DO NOTHING` keeps
   * the first-seen `mime`/`size` for a given content — mime is metadata *about the
   * bytes*, and the bytes (hence the id) are what a caller re-uploads, so a second
   * upload of the same content is a pure no-op. Does NOT gate or ref — the route
   * gates the upload and refs the asset to a page.
   *
   * `mime` MUST already be a sanitized, safe-to-serve type (the route runs
   * `safeAssetMime` before calling in — an allowlisted image or audio or
   * `application/octet-stream`). Because only sanitized mimes are ever stored, the
   * first-seen-mime dedup above can never be poisoned into serving an executable
   * type (the stored-XSS defense; see the upload route).
   *
   * `opts.maxTotalBytes` (Assets A6) enforces a per-instance total-storage budget:
   * storing a NEW asset that would push `SUM(size)` past the budget throws
   * {@link AssetBudgetError} (→ route 507) instead of inserting. A byte-identical
   * re-upload of already-stored content is always allowed — dedup adds no bytes, so
   * the budget can never wedge a library out of re-saving content it already holds.
   * The check + insert are ONE statement so no window exists between reading `SUM`
   * and inserting on the embedded store (PGlite serializes every query through its
   * mutex). On real Postgres under READ COMMITTED two concurrent uploads can each
   * read the same pre-insert `SUM` and both pass — a BOUNDED overshoot of at most
   * one in-flight asset per racing writer (≤10 MiB each), which is fine for a
   * generous soft budget; the periodic GC reclaims any slack. Absent/negative budget
   * ⇒ unbudgeted (legacy behavior).
   */
  private async putAssetUsing(
    db: Db,
    bytes: Uint8Array,
    mime: string,
    opts: {maxTotalBytes?: number},
  ): Promise<{id: string}> {
    const id = await assetHash(bytes);
    // Bind a Buffer. PGlite accepts a bare Uint8Array or a Buffer; the remote
    // postgres.js (porsager) driver serializes a Buffer to BYTEA. Buffer is the
    // shape both accept — belt-and-braces, not strictly required by either today.
    const buf = Buffer.from(bytes);
    const budget = opts.maxTotalBytes;
    if (budget != null && budget >= 0) {
      // Atomic budget-guarded insert. The row lands only if the asset already
      // exists (dedup — no new bytes) OR the running total plus this asset's size
      // stays within budget. `RETURNING id` is non-empty ONLY on a fresh insert;
      // an empty result means either a dedup no-op (id already present) or a budget
      // rejection (new content that didn't fit) — distinguished by a follow-up
      // existence check below.
      // `$5`/`$6` are a separate bigint copy of the size + the budget so the size
      // parameter ($4, the int4 `size` column) isn't deduced into the bigint SUM
      // arithmetic too (PGlite rejects a parameter with two inferred types).
      const inserted = await db.query<{id: string}>(
        `INSERT INTO assets (id, bytes, mime, size)
         SELECT $1, $2, $3, $4
         WHERE EXISTS (SELECT 1 FROM assets WHERE id = $1)
            OR COALESCE((SELECT SUM(size) FROM assets), 0) + $5::bigint <= $6::bigint
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [id, buf, mime, bytes.byteLength, bytes.byteLength, budget],
      );
      if (inserted.length > 0) return {id}; // freshly stored within budget
      // No fresh insert: either the content was already present (dedup — fine) or
      // it's new and over budget. A present row ⇒ dedup; an absent one ⇒ reject.
      const exists = await db.query<{one: number}>('SELECT 1 AS one FROM assets WHERE id = $1', [id]);
      if (exists.length > 0) return {id};
      throw new AssetBudgetError(await this.assetStorageBytesUsing(db), bytes.byteLength, budget);
    }
    await db.query(
      `INSERT INTO assets (id, bytes, mime, size) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO NOTHING`,
      [id, buf, mime, bytes.byteLength],
    );
    return {id};
  }

  async putAsset(bytes: Uint8Array, mime: string, opts: {maxTotalBytes?: number} = {}): Promise<{id: string}> {
    return this.putAssetUsing(this.db, bytes, mime, opts);
  }

  /**
   * Store an authenticated upload and create its reachability edge atomically. `held` keeps
   * it from the page's public, unless the page has it already: see {@link canReadAsset}. The
   * answer says whether it is.
   *
   * With `agent`, an agent uploads it. A file can take long to arrive, so its token, its access
   * and whether the page's changes are reviewed are read here, under the locks that every
   * change of theirs takes, and not when the request began.
   */
  async putAssetAndRef(
    bytes: Uint8Array,
    mime: string,
    pageId: string,
    {held = false, agent, ...opts}: {maxTotalBytes?: number; held?: boolean; agent?: {tokenId: string; principal: Principal}} = {},
  ): Promise<{id: string; held?: true}> {
    if (agent) {
      // The pages above can share theirs with it, so they hold still as well.
      return this.withAgentEditLocks(async (tx) => ({pages: [pageId, ...(await readAccessNodes(tx, [pageId])).keys()], databases: [], policy: [pageId]}), async (store) => {
        await store.assertAgentMayWrite(agent, pageId);
        const reviewed = (await store.effectiveAgentEdits(pageId)) !== 'direct';
        return store.putAssetAndRef(bytes, mime, pageId, {...opts, held: held || reviewed});
      });
    }
    return this.pageWriteTx(async (tx) => {
      await this.assertPageLiveTx(tx, pageId);
      const stored = await this.putAssetUsing(tx, bytes, mime, opts);
      await tx.query(
        `INSERT INTO asset_refs (asset_id, page_id, held)
         SELECT $1, id, $3 AND position($1 IN data::text) = 0 AND position($1 IN properties::text) = 0 FROM pages WHERE id = $2
         ON CONFLICT (asset_id, page_id) DO UPDATE SET held = EXCLUDED.held, created_at = now() WHERE asset_refs.held`,
        [stored.id, pageId, held],
      );
      const [ref] = await tx.query<{held: boolean}>('SELECT held FROM asset_refs WHERE asset_id = $1 AND page_id = $2', [stored.id, pageId]);
      return ref?.held ? {...stored, held: true} : stored;
    });
  }

  /** Under {@link withAgentEditLocks}: the token still lives and may still change the page. */
  private async assertAgentMayWrite({tokenId, principal}: {tokenId: string; principal: Principal}, pageId: string): Promise<void> {
    await this.requireAgentToken(tokenId);
    requireDecision('write', await this.decidePageAccess(principal, pageId));
  }

  /** Within a transaction: the token still lives, may change things, and stays so until the end. */
  private async requireAgentToken(tokenId: string): Promise<void> {
    const live = await this.db.query(
      `SELECT 1 FROM agent_tokens WHERE id = $1 AND scope = 'write' AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > clock_timestamp()) FOR SHARE`, [tokenId],
    );
    if (!live.length || !(await isAgentApiEnabled(this))) throw new HTTPException(401, {message: 'unauthorized'});
  }

  private async assetStorageBytesUsing(db: Db): Promise<number> {
    const rows = await db.query<{total: string | number | null}>(
      'SELECT COALESCE(SUM(size), 0) AS total FROM assets',
    );
    return Number(rows[0]?.total ?? 0);
  }

  /** Total bytes currently held in the asset store (`SUM(size)`, 0 when empty) —
   *  the figure the A6 storage budget is measured against. */
  async assetStorageBytes(): Promise<number> {
    return this.assetStorageBytesUsing(this.db);
  }

  /** Fetch an asset's bytes + mime + size by content-hash id, or `null` if absent.
   *  UNGATED — call {@link getAssetFor} on the request path.
   *
   *  BYTEA comes back as a `Uint8Array` from PGlite and from postgres.js alike (and
   *  as a `\x…` hex string from some other drivers); {@link toBytes} normalizes all
   *  three. All current tests run on PGlite — the postgres.js path shares the exact
   *  same SQL and is covered by the driver's documented BYTEA↔Uint8Array contract. */
  async getAsset(id: string): Promise<{bytes: Uint8Array; mime: string; size: number} | null> {
    const rows = await this.db.query<{bytes: Uint8Array | string; mime: string; size: number | string}>(
      'SELECT bytes, mime, size FROM assets WHERE id = $1',
      [id],
    );
    if (rows.length === 0) return null;
    return {bytes: toBytes(rows[0].bytes), mime: rows[0].mime, size: Number(rows[0].size)};
  }

  /**
   * Record that `pageId` references `assetId` — the reachability/gating edge. An
   * asset inherits the read-gate of every page that references it, so ref-ing it to
   * a page the caller can write makes it reachable to that page's readers.
   * Idempotent (composite PK ⇒ a repeat ref is a no-op).
   */
  async refAsset(assetId: string, pageId: string): Promise<void> {
    return this.pageWriteTx(async (tx) => {
      await this.assertPageLiveTx(tx, pageId);
      await tx.query(
        `INSERT INTO asset_refs (asset_id, page_id) VALUES ($1, $2)
         ON CONFLICT (asset_id, page_id) DO UPDATE SET held = FALSE WHERE asset_refs.held`,
        [assetId, pageId],
      );
    });
  }

  /** Drop a page's reference to an asset (the inverse of {@link refAsset}). */
  async unrefAsset(assetId: string, pageId: string): Promise<void> {
    return this.pageWriteTx(async (tx) => {
      await this.assertPageLiveTx(tx, pageId);
      await tx.query('DELETE FROM asset_refs WHERE asset_id = $1 AND page_id = $2', [assetId, pageId]);
    });
  }

  /** The page ids that reference an asset — its reachability set (the pages whose
   *  read-gate the asset inherits). Empty ⇒ the asset is unreachable. */
  async pagesReferencingAsset(assetId: string): Promise<string[]> {
    const rows = await this.db.query<{page_id: string}>(
      'SELECT page_id FROM asset_refs WHERE asset_id = $1',
      [assetId],
    );
    return rows.map((r) => r.page_id);
  }

  /**
   * May the principal read this asset? True iff they can read at least one page
   * that references it — the asset inherits its referencing pages' read-gate. An
   * asset with no reachable/readable referencing page is invisible (default-deny,
   * no existence oracle: an absent asset and an unreadable one answer alike). The
   * roster lookup is amortised across the (usually one) referencing pages via a
   * shared {@link AccessBase}.
   *
   * A file that an agent uploaded where its changes are reviewed is `held`: until the page has
   * it, it is for those who see the page's suggestions ({@link hasOwnAccess}). The database
   * ends that itself when the page is written (migration 0041).
   */
  async canReadAsset(principal: Principal, assetId: string): Promise<boolean> {
    const refs = await this.db.query<{page_id: string; held: boolean}>('SELECT page_id, held FROM asset_refs WHERE asset_id = $1', [assetId]);
    if (refs.length === 0) return false;
    const base = await this.accessBase(principal);
    for (const {page_id: pageId, held} of refs) {
      const {decision, exists} = await this.decidePageAccess(principal, pageId, base);
      if (exists && decision.canRead && (!held || hasOwnAccess(decision))) return true;
    }
    return false;
  }

  /** Read-gated asset fetch: the bytes+mime iff the principal can read a referencing
   *  page, else `null` (route → 404, no existence oracle). */
  async getAssetFor(
    principal: Principal,
    id: string,
  ): Promise<{bytes: Uint8Array; mime: string; size: number} | null> {
    if (!(await this.canReadAsset(principal, id))) return null;
    return this.getAsset(id);
  }

  /**
   * Garbage-collect assets no page document actually uses (Assets A6). Folded into
   * the OB-164 maintenance job so orphaned binary blobs don't accumulate on the
   * autovacuum-less embedded store.
   *
   * **Why the document scan is the source of truth (the safety property).**
   * `asset_refs` can be STALE: A2 refs an asset to its *hosting* page at upload,
   * but a block that MOVES to a different page keeps only the original page's ref
   * (block-move re-ref is a deferred follow-up). So an asset can have ZERO refs
   * while a moved block on ANOTHER page still renders it. Trusting `asset_refs`
   * alone would reap that asset → a broken image. Instead we treat what is stored as
   * the truth: an asset is reapable only when its 64-hex content id appears in none of
   * the places that `unusedAssets.ts` reads. These are every page's `data` and
   * `properties`, every old version of every page, the settings of databases and of the
   * library, plugins, comments, and suggestions that are open or were decided recently. The `image`
   * block's plain-text `assetId` always lands in the `data` blockdoc JSON projection, and `properties`
   * (cover config, future uploadable file-attachment fields) is scanned too so an
   * assetId that starts landing there the day such a feature ships is not silently
   * reaped. The `NOT EXISTS asset_refs` clause is a cheap, conservative pre-filter
   * (an asset that still has any ref is kept regardless), and the id-in-document scan
   * is the confirming check that makes the GC block-move-safe: 0 refs but present in a
   * page document ⇒ KEPT.
   *
   * It reads the whole library, in small parts with pauses, so the maintenance job calls
   * it once a day as long as there are files in question.
   *
   * **Files that wait for review.** A `held` ref (migration 0041) only says that an agent
   * uploaded the file to that page. It keeps the file for the grace period, and after that a
   * suggestion has to name it that is open, or was decided within the grace period (a page is
   * saved after its suggestion is accepted). So the file of a rejected or deleted suggestion
   * goes like any other unused file. Its hold stays until then: it is never open to the page's
   * public.
   *
   * Backup capture's `referencedAssets` deliberately mirrors this substring
   * predicate (including future keys and `/assets/<id>` URLs), so anything this
   * GC preserves from a live page is also included in a v3 backup.
   *
   * **Includes TRASHED pages (data-loss fix).** The scan does NOT filter on
   * `deleted_at` — a soft-deleted page is restorable for the whole trash-retention
   * window (30d by default), far longer than the 24h GC grace. If the scan skipped
   * trashed pages, an asset kept ONLY by the document of a page that was just trashed
   * (the 0-ref block-move/copy case this scan exists for) would be reaped 24h later,
   * and restoring the page within retention would surface a permanently broken image.
   * Keeping an asset while ANY page's document (live or trashed) references it aligns
   * asset GC with trash retention: the asset becomes reapable only once its last
   * holding page is HARD-purged (which also cascade-drops any `asset_refs`).
   *
   * **Grace period.** Only assets older than `graceMs` (default 24h) are eligible,
   * so a just-uploaded asset that hasn't been saved into a page's document yet (the
   * upload lands before the autosave) is never reaped out from under a pending save.
   *
   * Conservative by construction — a false reap is a lost image, so anything
   * ambiguous is kept. The FK `asset_refs.asset_id → assets(id) ON DELETE CASCADE`
   * cleans up any (already-absent, by the pre-filter) refs when the row goes.
   * Returns what it reaped, for the maintenance-job log.
   */
  async gcUnreferencedAssets(opts: {graceMs?: number; signal?: AbortSignal} = {}): Promise<UnusedAssets> {
    const graceMs = Math.max(0, Math.trunc(opts.graceMs ?? 24 * 60 * 60 * 1000));
    return deleteUnusedAssets(this.db, {graceMs, signal: opts.signal});
  }
}

/**
 * The page-independent inputs to an {@link authorize} decision, resolved once per
 * request/event by {@link PageStore.accessBase} and threaded through a batch so a
 * list/stream pass needs only one roster lookup.
 */
export interface AccessBase {
  /** The full instance policy (for default-visibility resolution). */
  full: InstanceConfig;
  /** The principal's active-persona role — ONLY from `resolveMemberRole` (N8). */
  role: MemberRole | null;
  /** The slice `authorize` consumes. */
  config: AccessCtx['config'];
  /** Whether the principal's email may drive persona / email-ACL matching (B1). */
  emailIsAuthoritative: boolean;
  /** For a device: who uses it, or null when it may do nothing any more. */
  device?: AccessCtx['device'];
}

// ── Sharing & access: input shapes + row mappers (OB-189) ────────────────────

/** Input to {@link PageStore.addMember}. `status` is required (Sasha N1). */
export interface AddMemberInput {
  /** Bound `iss#sub`; omit/null for an unclaimed email persona. */
  subject?: string | null;
  /** Persona email (lowercased on write); omit for a subject/handle member. */
  email?: string | null;
  /** Pinned email-authority for a persona (B1); defaults to the instance's
   *  `emailAuthority` when omitted. */
  issuer?: string;
  role?: MemberRole;
  /** Explicit lifecycle — an email invite MUST pass `'invited'` (Sasha N1). */
  status: MemberStatus;
  /** Row provenance (OB-199); defaults to `'local'` (a hand-issued invite). The
   *  managed-roster sync passes `'managed'`. */
  source?: MemberSource;
  invitedBy?: string | null;
}

/** Patch to {@link PageStore.updateMember}; only provided fields change. */
export interface MemberPatch {
  subject?: string | null;
  role?: MemberRole;
  status?: MemberStatus;
}

/**
 * One desired managed-roster member (OB-199), already resolved by the syncer
 * (owner-reconciled, deduped, site-owner-filtered). Exactly one identity key is
 * authoritative: a bound `subject` (preferred — stored as a subject member) or an
 * `email` persona. `issuer` pins the email-authority for a persona row (B1).
 */
export interface ManagedMemberInput {
  subject: string | null;
  email: string | null;
  issuer: string;
  role: MemberRole;
}

/** Counts from a {@link PageStore.syncManagedRoster} reconcile (observability). */
export interface RosterSyncResult {
  /** Managed rows inserted (new library members). */
  added: number;
  /** Managed rows whose role was reconciled. */
  updated: number;
  /** Managed rows removed (dropped from the library). */
  removed: number;
  /** Desired entries skipped because a local invite already covers them. */
  skipped: number;
}

/** Input to {@link PageStore.setPageAcl} — exactly one grantee key. */
export interface AclGrantInput {
  subject?: string | null;
  email?: string | null;
  /** Pinned email-authority for an email grant (B1); defaults to the instance's
   *  `emailAuthority`. Ignored for a subject grant. */
  issuer?: string | null;
  level: AclLevel;
  /** Also for the pages under this one. Left out, it stays as it is for this person. */
  under?: boolean;
  invitedBy?: string | null;
}

/** Key identifying one ACL grant for removal: by subject XOR by email. */
export type AclKey = {subject: string} | {email: string};

/**
 * Config footgun guard (OB-182 §2.4, Sasha N2): `emailAuthority` MUST be one of
 * `trustedIssuers`. If it names an issuer the instance doesn't trust, no token
 * from it ever verifies, so every persona / email-ACL grant silently stops
 * matching — it fails *safe* (→ deny) but invisibly. Reject the write instead of
 * letting the policy drift into that dead state. Shared by `updateInstanceConfig`
 * and `claimOwnership`.
 */
function assertEmailAuthorityTrusted(config: InstanceConfig): void {
  if (config.emailAuthority && !config.trustedIssuers.some((i) => i.issuer === config.emailAuthority)) {
    throw new HTTPException(400, {
      message: `emailAuthority ${config.emailAuthority} must be one of trustedIssuers: set emailAuthority to one of them too`,
    });
  }
}

/** Lowercase + trim an email, or `null`. */
function normalizeEmail(email: string | null | undefined): string | null {
  const trimmed = email?.trim().toLowerCase();
  return trimmed ? trimmed : null;
}

/** Pick the higher-privilege role (admin ≻ viewer) across matching roster rows. */
function higherRole(current: MemberRole | null, next: string): MemberRole | null {
  if (next === 'admin' || current === 'admin') return 'admin';
  if (next === 'viewer' || current === 'viewer') return 'viewer';
  return current;
}

const MEMBER_COLS = 'id, subject, email, issuer, role, status, source, invited_by, created_at';

interface MemberRow {
  id: string;
  subject: string | null;
  email: string | null;
  issuer: string;
  role: string;
  status: string;
  source: string;
  invited_by: string | null;
  created_at: Date | string;
}

function memberFromRow(row: MemberRow): Member {
  return {
    id: row.id,
    subject: row.subject ?? null,
    email: row.email ?? null,
    issuer: row.issuer,
    role: row.role as MemberRole,
    status: row.status as MemberStatus,
    source: (row.source as MemberSource) ?? 'local',
    invitedBy: row.invited_by ?? null,
    createdAt: toIso(row.created_at),
  };
}

const ACL_COLS = 'page_id, subject, email, issuer, level, under, invited_by, created_at';

// Prefixed, so they can join a grant or a database without a name clash.
const PAGE_REF_COLS = 'p.id AS ref_id, p.name AS ref_name, p.deleted_at IS NOT NULL AS ref_trashed';

interface PageRefRow {
  ref_id: string;
  ref_name: string | null;
  ref_trashed: boolean;
}

function pageRefFromRow(row: PageRefRow): AccessPageRef {
  return {id: row.ref_id, name: row.ref_name, trashed: row.ref_trashed};
}

interface AclRow {
  page_id: string;
  subject: string | null;
  email: string | null;
  issuer: string | null;
  level: string;
  under: AclLevel | null;
  invited_by: string | null;
  created_at: Date | string;
}

function aclFromRow(row: AclRow): PageAcl {
  return {
    pageId: row.page_id,
    subject: row.subject ?? null,
    email: row.email ?? null,
    issuer: row.issuer ?? null,
    level: row.level as AclLevel,
    under: row.under !== null,
    ...(row.under === 'read' && row.level === 'write' ? {underLevel: row.under} : {}),
    invitedBy: row.invited_by ?? null,
    createdAt: toIso(row.created_at),
  };
}

interface PluginRow {
  id: string;
  manifest: unknown;
  files: unknown;
  signature: unknown;
  enabled: boolean;
  installed_at: string | Date;
}

function pluginFromRow(row: PluginRow): StoredPlugin {
  return {
    manifest: row.manifest as StoredPlugin['manifest'],
    files: row.files as StoredPlugin['files'],
    signature: (row.signature as StoredPlugin['signature']) ?? undefined,
    enabled: row.enabled,
    installedAt: new Date(row.installed_at).toISOString(),
  };
}

const notOnThisPage = (): HTTPException => new HTTPException(400, {message: 'A suggestion can only change the page it is filed under'});

// ── Suggestions + comments row mappers ───────────────────────────────────────

const SUGGESTION_COLS =
  'id, page_id, author_kind, author_name, kind, target, before_text, after_text, status, payload, ' +
  'author_subject, author_issuer, author_verified, author_email_key, asked_by, created_at, updated_at';

interface SuggestionRow {
  id: string;
  page_id: string;
  author_kind: string;
  author_name: string;
  kind: string;
  target: SuggestionTarget | string | null;
  before_text: string;
  after_text: string;
  status: string;
  payload: Record<string, unknown> | string | null;
  author_subject: string | null;
  author_issuer: string | null;
  author_verified: string | null;
  author_email_key: string | null;
  asked_by: Asker | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

type MemberTest = (account: Account | null) => boolean | undefined;

/** The database couldn't read the text as an id. Then no page has it. */
const isNoId = (error: unknown): boolean => ['22P02', '22021'].includes((error as {code?: string} | null)?.code ?? '');

const accountOf = (row: {author_subject: string | null; author_issuer: string | null; author_verified: string | null; author_email_key: string | null}): Account | null =>
  row.author_subject && row.author_verified
    ? {subject: row.author_subject, issuer: row.author_issuer ?? '', via: row.author_verified as VerifiedVia, emailKey: row.author_email_key} : null;

const askerFrom = (row: SuggestionRow): Asker | null => (row.asked_by ? parseJson<Asker | null>(row.asked_by, null) : null);

function suggestionFromRow(row: SuggestionRow, member?: MemberTest): StoredSuggestion {
  const asker = askerFrom(row);
  return {
    id: row.id,
    pageId: row.page_id,
    authorKind: isVisitor(row.author_verified) ? 'human' : row.author_kind as StoredSuggestion['authorKind'],
    kind: row.kind as StoredSuggestion['kind'],
    target: parseJson<SuggestionTarget>(row.target, {}),
    before: row.before_text ?? '',
    after: row.after_text ?? '',
    status: row.status as StoredSuggestion['status'],
    payload: parseJson<Record<string, unknown>>(row.payload, {}),
    ...authorFields(row, member),
    ...(asker ? assistantFor(row.author_name, asker, member?.(asker)) : {}),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/** Project the server-stamped author columns (OB-165), omitting nulls. */
function authorFields(row: {
  author_name: string;
  author_subject: string | null;
  author_issuer: string | null;
  author_verified: string | null;
  author_email_key: string | null;
}, member?: MemberTest): AuthoredIdentity & {authorName: string} {
  const out: AuthoredIdentity & {authorName: string} = namedAs(row.author_name, row.author_verified, row.author_subject);
  const belongs = member?.(accountOf(row));
  if (belongs !== undefined) out.authorMember = belongs;
  if (row.author_subject) out.authorSubject = withoutDevice(row.author_subject);
  if (row.author_issuer) out.authorIssuer = row.author_issuer;
  if (row.author_verified) out.authorVerified = row.author_verified as VerifiedVia;
  return out;
}

const COMMENT_COLS =
  'id, page_id, suggestion_id, block_id, parent_id, author_name, body, ' +
  'author_subject, author_issuer, author_verified, author_email_key, created_at';

interface CommentRowRecord {
  id: string;
  page_id: string;
  suggestion_id: string | null;
  block_id: string | null;
  parent_id: string | null;
  author_name: string;
  body: CommentRun[] | string | null;
  author_subject: string | null;
  author_issuer: string | null;
  author_verified: string | null;
  author_email_key: string | null;
  created_at: Date | string;
}

function commentFromRow(row: CommentRowRecord, member?: MemberTest): StoredComment {
  return {
    id: row.id,
    pageId: row.page_id,
    suggestionId: row.suggestion_id ?? null,
    blockId: row.block_id ?? null,
    parentId: row.parent_id ?? null,
    authorKind: row.author_verified === 'pat' ? 'ai' : 'human',
    body: parseJson<CommentRun[]>(row.body, []),
    ...authorFields(row, member),
    createdAt: toIso(row.created_at),
  };
}

// ── Edit log row mapper ──────────────────────────────────────────────────────

const EDIT_COLS =
  'id, page_id, author_subject, author_issuer, author_name, verified_via, kind, assertion_kid, assertion_jti, summary, created_at';

interface EditRow {
  id: string;
  page_id: string | null;
  author_subject: string;
  author_issuer: string;
  author_name: string;
  verified_via: string;
  kind: string;
  assertion_kid: string | null;
  assertion_jti: string | null;
  summary: string;
  created_at: Date | string;
}

function editFromRow(row: EditRow): StoredEdit {
  const by = namedAs(row.author_name, row.verified_via, row.author_subject);
  // For these the details are the author's name. Old ones have what a visitor said it was.
  const named = by.visitor !== undefined && (row.kind === 'suggestion.create' || row.kind === 'comment.create');
  return {
    id: row.id,
    pageId: row.page_id ?? null,
    authorSubject: withoutDevice(row.author_subject),
    authorIssuer: row.author_issuer ?? '',
    ...by,
    verifiedVia: row.verified_via as VerifiedVia,
    kind: row.kind,
    // Which computer it was stays in the log.
    assertionKid: row.verified_via === 'device' ? null : row.assertion_kid ?? null,
    assertionJti: row.assertion_jti ?? null,
    summary: named ? by.authorName : row.summary ?? '',
    createdAt: toIso(row.created_at),
  };
}

// ── Page version row mapper (PVH-1) ──────────────────────────────────────────
//
// The wire types {@link PageVersionMeta}/{@link StoredPageVersion} are the SDK's
// (one source of truth shared with the client); this maps a DB row onto them.

interface PageVersionRow {
  id: string;
  page_id: string;
  data?: PageSnapshot | string | null;
  author_subject: string | null;
  author_issuer: string | null;
  author_name: string | null;
  author_verified: string | null;
  created_at: Date | string;
}

function pageVersionMetaFromRow(row: PageVersionRow): PageVersionMeta {
  // A version from before says it only in the subject of a guest.
  const via = row.author_verified ?? (row.author_subject?.startsWith('guest:') ? 'guest' : null);
  return {
    id: row.id,
    pageId: row.page_id,
    authorSubject: withoutDevice(row.author_subject ?? null),
    authorIssuer: row.author_issuer ?? null,
    ...(isVisitor(via, row.author_subject) ? namedAs(row.author_name, via, row.author_subject) : {authorName: row.author_name ?? null}),
    createdAt: toIso(row.created_at),
  };
}

function pageVersionFromRow(row: PageVersionRow): StoredPageVersion {
  return {...pageVersionMetaFromRow(row), data: parseSnapshot(row.data)};
}
