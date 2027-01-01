/**
 * New pages, rows and databases that wait for a person (see `proposals.ts` in the SDK).
 *
 * A proposal is written once and never changed. Accepting makes a new page with the id that
 * was chosen when it was stored, closed to everybody who isn't a member, and deciding
 * either way deletes the text.
 */

import {HTTPException} from 'hono/http-exception';
import {
  DATABASE_TOOL_PROPERTY_TYPES, DatabaseToolError, PROPOSALS_WAITING_MAX, PROPOSAL_MAX_BYTES, RichTextInputError, blockTreeError, buildDatabaseToolProperty, CONTAINER_BLOCK_TYPES, isPluginBlockType, TEXT_BLOCK_TYPES,
  findUnknownBlockType, firstLines, invalidBlockTreeProps, projectAppendBlocks, resolveDatabaseToolRowValues, unknownBlockTypeMessage,
  type AppendBlock, type DatabaseProperty, type DatabasePropertyType, type DatabaseSchema, type Decision, type Principal, type ProjectedBlock,
  type ProposalInput, type ProposalKind, type ProposalList, type ProposalPart, type ProposalReceipt, type ProposalShown, type ProposalStatus, type StoredComment, type StoredDatabase, type StoredPage, type StoredProposal, type VerifiedVia,
} from '@book.dev/sdk';
import {authoredSubject} from './agentWriteGate';
import type {Db} from './dbCore';
import {lockAccessTree} from './accessTree';
import {isVisitor, namedAs} from './authorship';
import {isLoopbackHostname} from './hostGuard';
import {randomUUID} from './uuid';

interface Column {
  name: string;
  type: DatabasePropertyType;
  options?: string[];
}

/** What accepting makes, apart from its name. */
interface Content {
  blocks: ProjectedBlock[];
  /** Of a row, by the id of the property. */
  values?: Record<string, unknown>;
  /** Of a database. */
  columns?: Column[];
}

export interface ProposedPage extends Content {
  id: string;
  kind: ProposalKind;
  /** The page it goes under, or the page of its database. */
  pageId: string;
  database: StoredDatabase | null;
  name: string;
  /** Who wrote it, as far as that is known for certain. */
  author: string;
}

/** What the store does for this file. */
export interface ProposalStore {
  db: Db;
  write<T>(run: (tx: Db) => Promise<T>): Promise<T>;
  /** Refuses a page that is in the trash, or under one that is. */
  live(tx: Db, pageId: string): Promise<void>;
  /** `null` when there is no such page. */
  decide(tx: Db, who: Principal, pageId: string): Promise<Decision | null>;
  /** Whether somebody may add pages to the library. */
  mayAdd(tx: Db, who: Principal): Promise<boolean>;
  database(tx: Db, pageId: string): Promise<StoredDatabase | null>;
  /** Kept by the server, not by people. */
  managed(tx: Db, databaseId: string): Promise<boolean>;
  plugins(tx: Db): Promise<ReadonlySet<string>>;
  /** The library's web address, usually only its host. */
  address(tx: Db): Promise<string | undefined>;
  /** Who could open what {@link make} makes there, and whether the page, or what it hands on,
   *  is open to more people than the members. */
  place(tx: Db, pageId: string, row: boolean): Promise<Place>;
  /** The names of those pages that somebody can open now. */
  openable(tx: Db, who: Principal, ids: string[]): Promise<ReadonlyMap<string, string>>;
  /** What people wrote about the proposals at a page, by proposal. */
  comments(tx: Db, pageId: string): Promise<ReadonlyMap<string, StoredComment[]>>;
  make(tx: Db, page: ProposedPage, by: Principal): Promise<StoredPage>;
}

export interface Place {
  opensTo: ProposalShown['opensTo'];
  shared: boolean;
  /** The library is open to visitors, so what is for the members has to say so itself. */
  openLibrary: boolean;
}

interface Row {
  id: string;
  page_id: string;
  new_id: string;
  kind: ProposalKind;
  status: ProposalStatus;
  name: string | null;
  content: Content | null;
  sender_name: string;
  sender_author: string;
  sender_app: boolean;
  sender_visitor: boolean;
  sender_removed: boolean;
  created_at: Date | string;
  decided_at: Date | string | null;
}

const COLS = `p.id, p.page_id, p.new_id, p.kind, p.status, p.name, p.content, p.sender_name, p.sender_author, p.sender_app, p.sender_visitor, p.created_at, p.decided_at,
  p.sender_token IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_tokens t WHERE t.id = p.sender_token AND t.revoked_at IS NULL) AS sender_removed`;

/** Everyone else (keys and connections, whatever they may do) only proposes. */
const PEOPLE: ReadonlySet<VerifiedVia> = new Set<VerifiedVia>(['jws', 'local', 'device', 'guest', 'unverified']);
const isPerson = (who: Principal): boolean => PEOPLE.has(who.verifiedVia);

const refuse = (status: 400 | 403 | 404 | 409 | 413 | 429, message: string): never => {
  throw new HTTPException(status, {message});
};
/** Also what somebody hears who may not know that it exists. */
const notFound = (): never => refuse(404, 'proposal not found');

const TYPES: ReadonlySet<DatabasePropertyType> = new Set(DATABASE_TOOL_PROPERTY_TYPES);
const iso = (at: Date | string): string => new Date(at).toISOString();

/** Deeper than any page is, and shallow enough for everything that walks through it. */
const DEEPEST = 64;
const tooDeep = (value: unknown): boolean => {
  let level = [value];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > DEEPEST) return true;
    level = level.flatMap((each) => (each && typeof each === 'object' ? Object.values(each) : []));
  }
  return false;
};

/** Text the database can't hold: a zero byte, or half of a character. */
const unstorable = (value: unknown): boolean => {
  if (typeof value === 'string') return value.includes('\u0000') || /[\ud800-\udfff]/u.test(value);
  if (Array.isArray(value)) return value.some(unstorable);
  return !!value && typeof value === 'object' && Object.entries(value).some(([key, each]) => unstorable(key) || unstorable(each));
};

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** Values as the row would hold them, or an error that says what doesn't fit. */
function fitValues(schema: DatabaseSchema, given: Record<string, unknown>): Record<string, unknown> {
  for (const [name, value] of Object.entries(given)) {
    if ([value].flat().some((each) => each && typeof each === 'object')) throw new DatabaseToolError('invalid_input', `"${name}" has to be text, a number, yes or no, or a list.`);
  }
  const columns = new Map(schema.properties.map((property) => [property.id, property]));
  const values = resolveDatabaseToolRowValues(schema, given);
  for (const [id, value] of Object.entries(values)) {
    const property = columns.get(id)!;
    const bad = (why: string): never => { throw new DatabaseToolError('invalid_input', `"${property.name}" ${why}.`); };
    if (!TYPES.has(property.type) || id.startsWith('sys_')) bad('can\'t be filled in by a proposal');
    if (value === null) delete values[id];
    else if (property.type === 'select' || property.type === 'status' || property.type === 'multi_select') {
      const options = new Set(property.options?.map((option) => option.id));
      if ([value].flat().some((each) => !options.has(String(each)))) bad('has no such option');
    }
  }
  return values;
}

const textOf = (property: DatabaseProperty, value: unknown): string =>
  [value].flat().map((each) => property.options?.find((option) => option.id === each)?.label ?? String(each)).join(', ');

/** The same text for the same content, whatever order the database returns its keys in. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (!isRecord(value)) return JSON.stringify(value) ?? 'null';
  return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
};

async function fingerprintOf(row: Pick<Row, 'id' | 'page_id' | 'kind'>, shown: ProposalShown): Promise<string> {
  const text = canonical({id: row.id, pageId: row.page_id, kind: row.kind, shown});
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A column as text, however a connector writes its options. */
function columnOf({name, type, options}: Record<string, unknown>): Record<string, unknown> {
  const text = (value: unknown): string => {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string' && typeof value !== 'number') throw new DatabaseToolError('invalid_input', 'The names, types and options of the properties have to be text.');
    return String(value);
  };
  return {name: text(name), type: text(type), ...(Array.isArray(options) ? {options: options.map((option) => text(isRecord(option) ? option.label : option))} : {})};
}

const COUNTED: Readonly<Record<string, ProposalPart>> = {formula: 'formula', htmlArtifact: 'embed', image: 'image', table: 'table', linkcard: 'link'};
const PLAIN: ReadonlySet<string> = new Set([...TEXT_BLOCK_TYPES, ...CONTAINER_BLOCK_TYPES, 'divider']);
const PARTS: readonly ProposalPart[] = ['text', 'formula', 'embed', 'image', 'table', 'link', 'other', 'file'];

/** Whether an address with this host is one in this library. */
type Ours = (host: string) => boolean;
const FILE_PATH = /^(?:(?:https?:)?\/\/([^/?#]+))?\/api\/assets\/([0-9a-f]{64})/;
/** The file that a value stands for, by its id or as an address in a library. `ours` says
 *  whether a full address is one of this library: another one has files of its own. */
const fileOf = (key: string, value: unknown, ours: Ours): string | null => {
  if (typeof value !== 'string' || !value) return null;
  if (key === 'assetId') return value;
  const [, host, file] = FILE_PATH.exec(value) ?? [];
  return file && (!host || ours(host.toLowerCase())) ? file : null;
};

/** The files that some content is meant to show. Text (`t`) that only mentions one doesn't count. */
function namedFiles(content: unknown, ours: Ours): string[] {
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    for (const [key, each] of Object.entries(value)) {
      const file = key === 't' ? null : fileOf(key, each, ours);
      if (file) found.add(file);
      walk(each);
    }
  };
  walk(content);
  return [...found];
}

/** The files that a picture or an embed shows, and that a card so counts as one of those. What
 *  another address shows can be something else than the file here with the same id. */
function shownFiles(blocks: readonly ProjectedBlock[], ours: Ours, found = new Set<string>()): Set<string> {
  for (const {type, props, children} of blocks) {
    const file = type === 'image' ? fileOf('assetId', props?.assetId, ours) ?? fileOf('src', props?.src, ours) : type === 'htmlArtifact' ? fileOf('assetId', props?.assetId, ours) : null;
    if (file) found.add(file);
    shownFiles(children ?? [], ours, found);
  }
  return found;
}

/** What is in the blocks beside the lines that a card shows. `files` are all that go along. */
function besideLines(blocks: readonly ProjectedBlock[], all: boolean, files: readonly string[], ours: Ours): ProposalShown['also'] {
  const count = new Map<ProposalPart, number>(all ? [] : [['text', 1]]);
  const shown = shownFiles(blocks, ours);
  const more = files.filter((id) => !shown.has(id)).length;
  if (more) count.set('file', more);
  const add = (part: ProposalPart) => count.set(part, (count.get(part) ?? 0) + 1);
  const walk = (list: readonly ProjectedBlock[]): void => {
    for (const {type, text, props, children} of list) {
      if (COUNTED[type]) add(COUNTED[type]);
      else if (type === 'code' && props?.live) add('formula');
      else if (!PLAIN.has(type)) add(isPluginBlockType(type) ? 'embed' : 'other');
      for (const run of text ?? []) if (run.a?.a) add('link');
      walk(children ?? []);
    }
  };
  walk(blocks);
  return PARTS.flatMap((part) => (count.has(part) ? [{part, count: count.get(part)!}] : []));
}

/** What the input asks for, in the one form that is stored, shown and made. */
function read(input: ProposalInput, database: StoredDatabase | null, plugins: ReadonlySet<string>): {name: string; content: Content} {
  if (!isRecord(input)) return refuse(400, 'A proposal is a JSON object.');
  if (tooDeep(input)) return refuse(400, 'The proposal is nested too deeply.');
  const {kind} = input;
  if (kind !== 'page' && kind !== 'row' && kind !== 'database') return refuse(400, 'A proposal is for a page, a row or a database.');
  const {name: given = ''} = input;
  if (given !== null && typeof given !== 'string') return refuse(400, 'The name has to be text.');
  const name = (given ?? '').trim();
  if (!name && kind !== 'row') return refuse(400, 'A name is required.');
  if (kind === 'database') {
    const {properties = []} = input;
    if (!Array.isArray(properties) || !properties.every(isRecord)) return refuse(400, 'The properties have to be a list.');
    const columns = properties.map((spec) => {
      const {name: column, type, options} = buildDatabaseToolProperty(columnOf(spec));
      return {name: column, type, ...(options ? {options: options.map(({label}) => label)} : {})};
    });
    return {name, content: {blocks: [], columns}};
  }
  const {blocks = []} = input;
  if (!Array.isArray(blocks)) return refuse(400, 'The blocks have to be a list.');
  const invalid = unknownBlockTypeMessage(findUnknownBlockType(blocks, {installedPluginIds: plugins})) ?? blockTreeError(blocks) ?? invalidBlockTreeProps(blocks);
  if (invalid) return refuse(400, invalid);
  const content: Content = {blocks: projectAppendBlocks(blocks as AppendBlock[], 'new')};
  if (kind === 'page') return {name, content};
  if (!database) return refuse(404, 'That page hosts no database.');
  const {properties = {}} = input;
  if (!isRecord(properties)) return refuse(400, 'The properties have to be an object.');
  return {name, content: {...content, values: fitValues(database.schema, properties)}};
}

/** The columns of a database that was proposed. */
export const proposedSchema = (columns: Column[]): DatabaseSchema => ({
  properties: columns.map((column) => buildDatabaseToolProperty({...column})),
  views: [{id: `v_${randomUUID().slice(0, 8)}`, name: 'Table', type: 'table', filters: [], sorts: []}],
});

const senderOf = (who: Principal): {key: string; token: string | null; name: string; app: boolean; visitor: boolean} => {
  const token = who.verifiedVia === 'pat' ? who.assertion?.kid ?? null : null;
  return {key: token ? `token:${token}` : `${who.verifiedVia}:${who.subject}`, token, name: who.name, app: !isPerson(who), visitor: isVisitor(who.verifiedVia, who.subject)};
};

export class Proposals {
  constructor(private readonly store: ProposalStore) {}

  /** Keep a proposal. The caller has checked that the sender may write at the page. With `app`,
   *  an app without a key says that it isn't the person it counts as. `host` is where it was
   *  sent to: addresses there are addresses in this library. */
  async propose(pageId: string, input: ProposalInput, who: Principal, app = false, host?: string): Promise<ProposalReceipt> {
    const {store} = this;
    return store.write(async (tx) => {
      await store.live(tx, pageId);
      const database = await store.database(tx, pageId);
      if (database && await store.managed(tx, database.id)) refuse(403, 'OpenBook looks after this database itself.');
      let read_: ReturnType<typeof read>;
      try {
        read_ = read(input, database, await store.plugins(tx));
      } catch (error) {
        if (error instanceof DatabaseToolError || error instanceof RichTextInputError) return refuse(400, error.message);
        throw error;
      }
      const {name, content} = read_;
      if (unstorable(name) || unstorable(content)) refuse(400, 'The text has characters that can\'t be stored.');
      const text = JSON.stringify(content);
      if (new TextEncoder().encode(name + text).length > PROPOSAL_MAX_BYTES) refuse(413, 'A proposal can hold 1 MB. Send a shorter one.');
      // Until this is stored, nothing that is decided here lets go of a file it needs.
      await this.holdFiles(tx, pageId);
      const has = new Set(await this.filesOf(tx, pageId, text));
      const web = await this.onTheWeb(tx);
      const ours = (at: string) => web(at) || at === host?.toLowerCase() || isLoopbackHostname(at.replace(/:\d+$/, ''));
      const missing = namedFiles(content, ours).filter((file) => !has.has(file));
      if (missing.length) refuse(400, `This page doesn't have the file ${missing[0].slice(0, 80)}. Upload it to this page again, then send the proposal with the id you get.`);
      const sender = {...senderOf(who), ...(app && isPerson(who) ? {name: '', app} : {})};
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`proposals:${sender.key}`]);
      const [{waiting}] = await tx.query<{waiting: number | string}>('SELECT count(*) AS waiting FROM proposals WHERE sender_key = $1 AND status = \'open\'', [sender.key]);
      if (Number(waiting) >= PROPOSALS_WAITING_MAX) refuse(429, `${PROPOSALS_WAITING_MAX} proposals are waiting already. Someone has to accept or reject some of them first.`);
      const id = randomUUID();
      await tx.query(
        `INSERT INTO proposals (id, page_id, new_id, kind, name, content, sender_key, sender_token, sender_name, sender_app, sender_author, sender_visitor)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12)`,
        [id, pageId, randomUUID(), input.kind, name, text, sender.key, sender.token, sender.name, sender.app, authoredSubject(who), sender.visitor],
      );
      return {id, kind: input.kind, pageId};
    });
  }

  /** What waits at a page, and what was decided there. Empty for anybody who can't decide. */
  async list(pageId: string, who: Principal): Promise<ProposalList> {
    const {db} = this.store;
    if (!await this.canDecide(who, pageId)) return {canDecide: false, proposals: []};
    const rows = await db.query<Row>(`SELECT ${COLS} FROM proposals p WHERE p.page_id = $1 ORDER BY p.created_at DESC, p.id`, [pageId]);
    const proposals: StoredProposal[] = [];
    for (const row of rows) {
      const proposal = await this.describe(db, row);
      delete proposal.shown?.blocks;
      proposals.push(proposal);
    }
    return {canDecide: true, proposals: await this.around(db, who, pageId, rows, proposals)};
  }

  async get(id: string, who: Principal): Promise<StoredProposal> {
    const row = await this.find(this.store.db, id, who);
    return (await this.around(this.store.db, who, row.page_id, [row], [await this.describe(this.store.db, row)]))[0];
  }

  /** Adds the pages that were made, for a reader who can open them, the comments, and whether
   *  the reader may accept it. */
  private async around(tx: Db, who: Principal, pageId: string, rows: Row[], proposals: StoredProposal[]): Promise<StoredProposal[]> {
    const made = new Map(rows.filter(({status}) => status === 'accepted').map((row) => [row.id, row.new_id]));
    const names = made.size ? await this.store.openable(tx, who, [...made.values()]) : new Map<string, string>();
    const comments = await this.store.comments(tx, pageId);
    const mayAdd = await this.store.mayAdd(tx, who);
    return proposals.map((proposal) => {
      const to = made.get(proposal.id);
      const said = comments.get(proposal.id);
      return {...proposal, ...(to && names.has(to) ? {made: {pageId: to, name: names.get(to)!}} : {}), ...(said ? {comments: said} : {}), ...(proposal.status === 'open' ? {canAccept: proposal.kind === 'row' || mayAdd} : {})};
    });
  }

  /** Make what was proposed, as it was shown. Doing it again leads to the same page. */
  async accept(id: string, fingerprint: unknown, by: Principal): Promise<{pageId: string; made: StoredPage | null}> {
    return this.settle(id, by, async (tx, row) => {
      if (row.status === 'accepted') return {pageId: row.new_id, made: null};
      if (row.status === 'rejected') return refuse(409, 'This proposal was rejected.');
      // Like making it directly. Whoever may only edit this page can add rows, but no pages.
      if (row.kind !== 'row' && !await this.store.mayAdd(tx, by)) return refuse(403, 'Someone who can add pages to this library has to accept it.');
      const {shown, fingerprint: now} = await this.describe(tx, row);
      if (!shown?.fits) return refuse(409, 'The database has changed, so this row no longer fits it. Reject the proposal and ask for a new one.');
      if (fingerprint !== now) return refuse(409, 'This is no longer what you were shown. Look at the proposal again.');
      // The lock under which any page is made.
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [row.new_id]);
      if ((await tx.query('SELECT 1 FROM pages WHERE id = $1', [row.new_id])).length) return refuse(409, 'The page for this proposal exists already.');
      const made = await this.store.make(tx, {
        ...row.content!, id: row.new_id, kind: row.kind, pageId: row.page_id, name: row.name ?? '', author: row.sender_author, database: await this.store.database(tx, row.page_id),
      }, by);
      if (!(await this.store.decide(tx, by, row.new_id))?.canWrite) return refuse(403, 'You couldn\'t open the new page. Someone who can has to accept it.');
      await this.close(tx, row, 'accepted');
      return {pageId: row.new_id, made};
    });
  }

  /** Turn a proposal down and delete its text. */
  async reject(id: string, by: Principal): Promise<{pageId: string}> {
    return this.settle(id, by, async (tx, row) => {
      if (row.status === 'accepted') return refuse(409, 'This proposal was accepted.');
      if (row.status === 'open') await this.close(tx, row, 'rejected');
      return {pageId: row.page_id};
    });
  }

  /** Whether somebody sees what waits at a page: a person who can edit it. */
  async canDecide(who: Principal, pageId: string, tx: Db = this.store.db): Promise<boolean> {
    return isPerson(who) && !!(await this.store.decide(tx, who, pageId))?.canWrite;
  }

  private async find(tx: Db, id: string, who: Principal, lock = false): Promise<Row> {
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return notFound();
    const [row] = await tx.query<Row>(`SELECT ${COLS} FROM proposals p WHERE p.id = $1${lock ? ' FOR UPDATE OF p' : ''}`, [id]);
    return row && await this.canDecide(who, row.page_id, tx) ? row : notFound();
  }

  /** One decision at a time, made with the rights and the page as they are then. */
  private settle<T>(id: string, by: Principal, run: (tx: Db, row: Row) => Promise<T>): Promise<T> {
    if (!isPerson(by)) return Promise.reject(new HTTPException(403, {message: 'Only a person can accept or reject a proposal.'}));
    return this.store.write(async (tx) => {
      const {page_id: pageId} = await this.find(tx, id, by);
      await lockAccessTree(tx);
      await this.store.live(tx, pageId);
      return run(tx, await this.find(tx, id, by, true));
    });
  }

  private async holdFiles(tx: Db, pageId: string): Promise<void> {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`proposal files:${pageId}`]);
  }

  /** Whether a host is the one of the library's web address. */
  private async onTheWeb(tx: Db): Promise<Ours> {
    // Mostly only the host is kept there, but it can be a whole address.
    const web = (await this.store.address(tx))?.toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '');
    return (host) => host === web;
  }

  /** Those files of a page whose id is anywhere in some text. */
  private async filesOf(tx: Db, pageId: string, text: string): Promise<string[]> {
    return (await tx.query<{asset_id: string}>('SELECT asset_id FROM asset_refs WHERE page_id = $1 AND position(asset_id IN $2) > 0 ORDER BY asset_id', [pageId, text])).map((ref) => ref.asset_id);
  }

  private async close(tx: Db, {id, page_id: pageId, new_id: newId, content}: Row, status: 'accepted' | 'rejected'): Promise<void> {
    const text = JSON.stringify(content);
    await this.holdFiles(tx, pageId);
    // The files it shows belong to what was made, and to nobody else who sees the page it
    // waited on. Only those that this page has: naming a file gives nobody access to it.
    if (status === 'accepted') {
      await tx.query(
        `INSERT INTO asset_refs (asset_id, page_id) SELECT asset_id, $2 FROM asset_refs WHERE page_id = $1 AND position(asset_id IN $3) > 0
         ON CONFLICT DO NOTHING`, [pageId, newId, text]);
    }
    // One that waited here for this alone waits no longer. The daily clean-up deletes it if
    // nothing uses it.
    await tx.query(
      `DELETE FROM asset_refs r WHERE r.page_id = $1 AND r.held AND position(r.asset_id IN $2) > 0
         AND NOT EXISTS (SELECT 1 FROM proposals p WHERE p.page_id = $1 AND p.id <> $3 AND p.status = 'open' AND position(r.asset_id IN p.content::text) > 0)
         AND NOT EXISTS (SELECT 1 FROM suggestions s WHERE s.page_id = $1 AND s.status <> 'rejected'
           AND position(r.asset_id IN concat_ws(' ', s.payload::text, s.target::text, s.after_text)) > 0)`, [pageId, text, id]);
    await tx.query('UPDATE proposals SET status = $2, name = NULL, content = NULL, decided_at = now() WHERE id = $1', [id, status]);
  }

  private async describe(tx: Db, row: Row): Promise<StoredProposal> {
    const {authorName, visitor} = namedAs(row.sender_name, row.sender_visitor ? 'guest' : null);
    const proposal: StoredProposal = {
      id: row.id, pageId: row.page_id, kind: row.kind, status: row.status,
      sender: {name: authorName, ...(visitor === undefined ? {} : {visitor}), app: row.sender_app, removed: row.sender_removed},
      createdAt: iso(row.created_at), decidedAt: row.decided_at && iso(row.decided_at),
    };
    if (row.status !== 'open' || !row.content) return proposal;
    const {blocks, values, columns} = row.content;
    const {opensTo, shared} = await this.store.place(tx, row.page_id, row.kind === 'row');
    const {lines, all} = firstLines(blocks);
    const shown: ProposalShown = {
      name: row.name ?? '', lines, also: besideLines(blocks, all, await this.filesOf(tx, row.page_id, JSON.stringify(row.content)), await this.onTheWeb(tx)), blocks,
      opensTo, sharedAround: shared, fits: true,
      ...(columns ? {columns} : {}),
    };
    if (values) {
      const database = await this.store.database(tx, row.page_id);
      const properties = new Map(database?.schema.properties.map((property) => [property.id, property]));
      shown.database = database?.name ?? '';
      shown.values = Object.entries(values).flatMap(([id, value]) => {
        const property = properties.get(id);
        return property ? [{name: property.name, type: property.type, value: textOf(property, value)}] : [];
      });
      try {
        shown.fits = !!database && canonical(fitValues(database.schema, values)) === canonical(values);
      } catch {
        shown.fits = false;
      }
    }
    return {...proposal, shown, fingerprint: await fingerprintOf(row, shown)};
  }
}

/**
 * Databases that were waiting as suggestions, whose page didn't exist yet. The page keeps the
 * id it would have had, so one that was made without being ticked off isn't made twice. What
 * people wrote about them goes along. None is left behind because it is long, or one too many.
 */
export async function adoptSuggestedDatabases(tx: Db): Promise<void> {
  const rows = await tx.query<{id: string; page_id: string; author_kind: string; author_subject: string | null; author_verified: string | null; payload: Record<string, unknown>; created_at: Date | string}>(
    `SELECT id, page_id, author_kind, author_subject, author_verified, payload, created_at FROM suggestions
     WHERE status = 'open' AND payload->>'applyKind' = 'create_database'
       AND (COALESCE(jsonb_typeof(payload->'pageId'), '') <> 'string' OR payload->>'pageId' = '')`,
  );
  for (const row of rows) {
    const {title, schema} = row.payload;
    let kept: ReturnType<typeof read>;
    try {
      kept = read({kind: 'database', name: String(title ?? ''), properties: suggestedColumns(schema)}, null, new Set());
    } catch {
      await tx.query('UPDATE suggestions SET status = \'rejected\', updated_at = now() WHERE id = $1', [row.id]);
      continue;
    }
    const app = row.author_kind === 'ai' || row.author_verified === 'pat';
    const id = randomUUID();
    await tx.query(
      `INSERT INTO proposals (id, page_id, new_id, kind, name, content, sender_key, sender_name, sender_app, sender_visitor, created_at)
       VALUES ($1, $2, $3, 'database', $4, $5::jsonb, $6, '', $7, $8, $9)`,
      [id, row.page_id, row.id, kept.name, JSON.stringify(kept.content), `${row.author_verified ?? 'guest'}:${row.author_subject ?? ''}`, app, isVisitor(row.author_verified, row.author_subject), row.created_at],
    );
    await tx.query('UPDATE comments SET suggestion_id = NULL, proposal_id = $2 WHERE suggestion_id = $1', [row.id, id]);
    await tx.query('DELETE FROM suggestions WHERE id = $1', [row.id]);
  }
}

/** The columns in a suggestion for a new database, as connectors from before proposals send it. */
export const suggestedColumns = (schema: unknown): Array<{name: string; type: string; options?: string[]}> =>
  (isRecord(schema) && Array.isArray(schema.properties) ? schema.properties.filter(isRecord) : []) as Array<{name: string; type: string; options?: string[]}>;
