/** The `save_web_page` tool: a web article as a page of its own, or as a database row. */
import {createHash} from 'node:crypto';
import {
  asBlockSnapshot,
  ASSET_IMAGE_MIMES,
  DEFAULT_MAX_ASSET_BYTES,
  modifyPage,
  projectAppendBlocks,
  resolveDatabaseToolRowValues,
  setBlockProps,
  textSnapshot,
  type AgentEditsMode,
  type DataClient,
  type DatabaseProperty,
  type PageSnapshot,
  type ProjectedBlock,
  type RowInput,
  type Run,
  type StoredDatabase,
  type StoredPage,
  WEB_SOURCE_BLOCK,
} from '@book.dev/sdk';
import {addressKey, cleanAddress, pictureWidth, type Article, type ArticleBlock} from './article';
import {readArticleApart} from './articleReader';
import {createWebFetch, parseAskedAddress, type WebFetch, type WebFetchNetwork} from './webFetch';

// MCP clients give a tool call about a minute.
const PAGE_MS = 15_000;
const PICTURES_MS = 25_000;
const MAX_PAGE_BYTES = 5 * 1024 * 1024;
const MAX_PICTURES = 60;
const MAX_PICTURE_BYTES = 60 * 1024 * 1024;
const PICTURES_AT_ONCE = 4;
/** Saves running at the same time in this process, for all clients together. */
const MAX_SAVES = 4;
let running = 0;

/** Set `OPENBOOK_SAVE_WEB_PAGE` to `0`, `false`, `off` or `no`, and this process never requests a web address for an agent. */
export const isSavingWebPagesOff = (): boolean => /^\s*(0|false|off|no)\s*$/i.test(process.env.OPENBOOK_SAVE_WEB_PAGE ?? '');

/** A refusal or failure, worded for the person who asked. */
export class SaveWebPageError extends Error {}
/** The one who runs this library took the permission back in the meantime. */
class StoppedError extends SaveWebPageError {}

export interface SaveWebPageInput {
  url: string;
  parentId?: string;
  databasePageId?: string;
}

export interface SaveWebPageContext {
  client: DataClient;
  /** Whether agents may change this page without review. */
  writePolicy: (pageId: string) => Promise<AgentEditsMode>;
  /** Propose blocks for the end of an existing page. Resolves to what to tell the agent. */
  propose: (page: {id: string; name: string | null}, blocks: ArticleBlock[]) => Promise<string>;
  /** Add a row the way agents add rows. Resolves with anything there is to say about it. */
  createRow: (database: StoredDatabase, input: RowInput) => Promise<{row: StoredPage; note: string}>;
  /**
   * Told the address before it is requested, and each one that it redirects to, so that whoever
   * runs this can see what was sent out. Resolves to why it may not be requested, if so. When
   * this fails, nothing is requested either.
   */
  logAddress: (address: string, redirected: boolean) => Promise<string | null>;
  /** Why this save may not go on, asked again before each request and before each change to the library. */
  stopped: () => Promise<string | null>;
  /** For tests only. The checks on addresses stay in place. */
  network?: WebFetchNetwork;
}

// ── Saving the same address only once ────────────────────────────────────────

/** The id of the block that says where a page comes from. It is how a saved address is found again. */
const sourceBlockId = (address: string): string => `${WEB_SOURCE_BLOCK}${createHash('sha256').update(addressKey(address)).digest('hex').slice(0, 24)}`;

/**
 * What the library has for an address: the `article` itself; a `bookmark`, a database row
 * with the address and nothing written in it; or `other`, a row with other content.
 */
interface Found {
  id: string;
  name: string | null;
  as: 'article' | 'bookmark' | 'other';
}

const blocksOf = (data: PageSnapshot): ProjectedBlock[] => (data.blockdoc as {blocks?: ProjectedBlock[]} | undefined)?.blocks ?? [];

const isSameAddress = (value: unknown, key: string): boolean => {
  try {
    return addressKey(String(value)) === key;
  } catch {
    return false; // empty, or not an address
  }
};

/** Whether a page starts with the note this tool writes. Accepting a proposal gives blocks new ids, so its link counts too. */
const holdsArticle = (data: PageSnapshot, address: string): boolean => blocksOf(data).some((block) => block.id === sourceBlockId(address)
  || (block.type === 'callout' && Array.isArray(block.text) && block.text.some(({a}) => typeof a?.a === 'string' && isSameAddress(a.a, addressKey(address)))));

/** Whether nothing is written on a page: no blocks, or only empty lines. */
const isBlank = (data: PageSnapshot): boolean => {
  const page = asBlockSnapshot(data);
  return page !== null && blocksOf(page).every((block) => block.type === 'paragraph' && !block.children?.length
    && (Array.isArray(block.text) ? block.text.every(({t}) => !t.trim()) : !block.text));
};

/** `'unknown'` when the library can't be searched, for example because its search needs a paid AI provider. */
async function findSaved(client: DataClient, address: string, database: StoredDatabase | null): Promise<Found | null | 'unknown'> {
  const key = addressKey(address);
  let bookmark: Found | null = null;
  if (database) {
    const columns = database.schema.properties.filter(({type}) => type === 'url').map(({id}) => id);
    let other: Found | null = null;
    for (const row of await client.listRows(database.id)) {
      if (!columns.some((column) => isSameAddress(row.properties[column], key))) continue;
      const data = (await client.getPage(row.id))?.data;
      const found = {id: row.id, name: row.name};
      if (data && holdsArticle(data, address)) return {...found, as: 'article'};
      if (data && isBlank(data)) bookmark ??= {...found, as: 'bookmark'};
      else other ??= {...found, as: 'other'};
    }
    if (other) return other;
  }
  const wanted = sourceBlockId(address);
  const results = await client.aiSearch(address, 25).then((answer) => answer.results, () => null);
  const page = results?.find(({blockId}) => blockId === wanted);
  if (page) return {id: page.pageId, name: page.title, as: 'article'};
  return bookmark ?? (results ? null : 'unknown');
}

// Two calls for one address must not both find nothing. Looking and creating happen under
// this lock, one call after the other. Nothing else is ever waited for while holding it.
const storing = new Map<string, Promise<unknown>>();

async function oneAtATime<T>(key: string, work: () => Promise<T>): Promise<T> {
  const before = storing.get(key);
  const mine = (async () => {
    await before?.catch(() => undefined);
    return work();
  })();
  storing.set(key, mine);
  try {
    return await mine;
  } finally {
    if (storing.get(key) === mine) storing.delete(key);
  }
}

// ── The page ─────────────────────────────────────────────────────────────────

const today = (): string => {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
};

/** The article with a note on top that says where it is from. */
function blocksFor(article: Article, saved: string): ArticleBlock[] {
  const about = [article.author, article.site, article.published].filter(Boolean).join(' · ');
  const runs: Run[] = [{t: `${about}\n`}, {t: article.url, a: {a: article.url}}, {t: `\nSaved ${saved}`}];
  return [{type: 'callout', props: {variant: 'info'}, text: {runs}}, ...article.blocks];
}

function snapshotOf(article: Article, saved: string): PageSnapshot {
  const [first, ...rest] = projectAppendBlocks(blocksFor(article, saved), 'web');
  return {...textSnapshot(), blockdoc: {blocks: [{...first, id: sourceBlockId(article.url)}, ...rest]}};
}

/** Columns recognised by name, in the languages of the app. */
const COLUMNS: ReadonlyArray<{fact: 'url' | 'author' | 'site' | 'published' | 'saved'; types: readonly string[]; name: RegExp}> = [
  {fact: 'url', types: ['url'], name: /./},
  {fact: 'url', types: ['text'], name: /^(url|link|web ?address|address|adresse|リンク|アドレス|链接|网址|地址)$/i},
  {fact: 'author', types: ['text', 'select', 'multi_select'], name: /^(authors?|by|writer|autor(en|in)?|著者|作者|執筆者)$/i},
  {fact: 'site', types: ['text', 'select', 'multi_select'], name: /^(site|website|publication|publisher|source|quelle|webseite|サイト|出典|网站|来源)$/i},
  {fact: 'published', types: ['date', 'text'], name: /^(published|publi(shed|cation) (on|date)|date published|veröffentlicht( am)?|公開日|発行日|发布日期|发布时间)$/i},
  {fact: 'saved', types: ['date', 'text'], name: /^(saved|saved on|date saved|added|archived|gespeichert( am)?|保存日|保存日期|保存时间)$/i},
];

/** The values that have a column to go in. A value a column can't take is left out. */
function columnValues(database: StoredDatabase, facts: Record<string, string | undefined>): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const used = new Set<string>();
  for (const {fact, types, name} of COLUMNS) {
    const value = facts[fact];
    if (!value || used.has(fact)) continue;
    const column = database.schema.properties.find((property: DatabaseProperty) => !(property.id in values) && types.includes(property.type) && name.test(property.name.trim()));
    if (!column) continue;
    try {
      Object.assign(values, resolveDatabaseToolRowValues({...database.schema, properties: [column]}, {[column.id]: value}));
      used.add(fact);
    } catch {
      // A choice column without this choice.
    }
  }
  return values;
}

// ── Pictures ─────────────────────────────────────────────────────────────────

const ascii = (bytes: Uint8Array, from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));

/** What kind of picture the bytes are. What the site calls them doesn't count. */
export function pictureType(bytes: Uint8Array): string | null {
  const type = bytes[0] === 0x89 && ascii(bytes, 1, 4) === 'PNG' ? 'image/png'
    : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff ? 'image/jpeg'
      : /^GIF8[79]a$/.test(ascii(bytes, 0, 6)) ? 'image/gif'
        : ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP' ? 'image/webp'
          : /^ftypavi[fs]$/.test(ascii(bytes, 4, 12)) ? 'image/avif'
            : null;
  return type && ASSET_IMAGE_MIMES.has(type) ? type : null;
}

/** How many pixels wide a picture is, from its first bytes. 0 when they don't say. */
export function pixelWidth(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    switch (pictureType(bytes)) {
    case 'image/png':
      return view.getUint32(16);
    case 'image/gif':
      return view.getUint16(6, true);
    case 'image/webp': {
      const kind = ascii(bytes, 12, 16);
      if (kind === 'VP8X') return 1 + (view.getUint32(24, true) & 0xffffff);
      return (kind === 'VP8L' ? 1 + view.getUint16(21, true) : view.getUint16(26, true)) & 0x3fff;
    }
    case 'image/jpeg':
      // One part after another, each with its length, up to the one that describes the frame.
      for (let at = 2; bytes[at] === 0xff; at += 2 + view.getUint16(at + 2)) {
        const part = bytes[at + 1];
        if (part >= 0xc0 && part <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(part)) return view.getUint16(at + 7);
      }
      return 0;
    default:
      return 0;
    }
  } catch {
    return 0; // cut short
  }
}

const pictureBlocks = (data: PageSnapshot): ProjectedBlock[] =>
  blocksOf(data).filter((block) => block.type === 'image' && typeof block.props?.src === 'string');

/** Store copies of the pictures and point the page at them. Returns how many blocks have one, and how many are of a kind that can't be stored. */
async function keepPictures(client: DataClient, fetchWeb: WebFetch, goOn: () => Promise<void>, pageId: string, data: PageSnapshot): Promise<{kept: number; otherKind: number}> {
  const addresses = [...new Set(pictureBlocks(data).map((block) => String(block.props!.src)))].slice(0, MAX_PICTURES);
  const signal = AbortSignal.timeout(PICTURES_MS);
  const stored = new Map<string, {assetId: string; width?: string}>();
  const other = new Set<string>();
  let left = MAX_PICTURE_BYTES;
  const worker = async (): Promise<void> => {
    for (let address = addresses.shift(); address && left > 0 && !signal.aborted; address = addresses.shift()) {
      try {
        const {bytes} = await fetchWeb(address, {
          accept: [...ASSET_IMAGE_MIMES].join(', '), types: ['image/', 'application/octet-stream', 'binary/octet-stream'],
          maxBytes: Math.min(DEFAULT_MAX_ASSET_BYTES, left), timeoutMs: PAGE_MS, signal, before: goOn, goOn,
        });
        const mime = pictureType(bytes);
        if (!mime) {
          other.add(address);
          continue;
        }
        left -= bytes.length;
        await goOn();
        stored.set(address, {assetId: (await client.putAsset(bytes, mime, pageId)).id, width: pictureWidth(pixelWidth(bytes))});
      } catch (error) {
        if (error instanceof StoppedError) throw error;
        // This one stays a link to the original, and the answer says so.
      }
    }
  };
  await Promise.all(Array.from({length: PICTURES_AT_ONCE}, worker));
  const otherKind = pictureBlocks(data).filter((block) => other.has(String(block.props!.src))).length;
  if (stored.size === 0) return {kept: 0, otherKind};
  let kept = 0;
  await goOn();
  await modifyPage(client, pageId, (latest) => {
    let next = latest.data;
    kept = 0;
    for (const block of pictureBlocks(next)) {
      const copy = stored.get(String(block.props!.src));
      if (!copy) continue;
      // The width the page gives comes first: the picture may have been sharper than that.
      const width = block.props!.width ?? copy.width;
      next = setBlockProps(next, block.id, {assetId: copy.assetId, src: null, ...(width ? {width} : {})})?.data ?? next;
      kept += 1;
    }
    return {id: latest.id, name: latest.name, data: next};
  });
  return {kept, otherKind};
}

// ── The tool ─────────────────────────────────────────────────────────────────

const quoted = (value: string | null): string => JSON.stringify(value ?? 'Untitled');
const notSaved = (page: Found): string => (page.as === 'article'
  ? `That address is saved already, as ${quoted(page.name)} (page ${page.id}). Nothing was changed.`
  : `The row ${quoted(page.name)} (page ${page.id}) has that address, and something else is written in it. The article was not saved, and nothing was changed. To keep it as well, save it without databasePageId.`);
/** What is missing or different. "Everything" is only said when the comparison with the page found nothing. */
const lossesOf = (notes: readonly string[]): string[] => (notes.length ? ['Not kept as it was:', ...notes.map((note) => `- ${note}`)] : ['Everything found in the article was kept.']);
const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const goOnUnless = (stopped: SaveWebPageContext['stopped']) => async (): Promise<void> => {
  const why = await stopped();
  if (why) throw new StoppedError(why);
};

/** Save a web page and say what became of it. Throws only errors made to be read. */
export async function saveWebPage(input: SaveWebPageInput, context: SaveWebPageContext): Promise<string> {
  if (isSavingWebPagesOff()) throw new SaveWebPageError('Saving web pages is turned off here (OPENBOOK_SAVE_WEB_PAGE).');
  const {client} = context;
  const wanted = cleanAddress(parseAskedAddress(input.url).href);
  if (input.parentId && input.databasePageId) throw new SaveWebPageError('Pass parentId or databasePageId, not both.');

  // Everything that can fail without the web fails before anything is requested.
  const database = input.databasePageId ? await client.getPageDatabase(input.databasePageId) : null;
  if (input.databasePageId && !database) throw new SaveWebPageError('That page hosts no database.');
  if (input.parentId && !(await client.getPage(input.parentId))) throw new SaveWebPageError('Parent page not found.');
  const known = await findSaved(client, wanted, database);
  if (known && known !== 'unknown' && known.as !== 'bookmark') return notSaved(known);

  if (running >= MAX_SAVES) throw new SaveWebPageError('Several web pages are being saved already. Try again in a moment.');
  running += 1;
  try {
    const fetchWeb = createWebFetch(context.network);
    const goOn = goOnUnless(context.stopped);
    const before = async (address: string, redirected: boolean): Promise<void> => {
      await goOn();
      const refusal = await context.logAddress(address, redirected)
        .catch(() => `The address ${redirected ? 'that this one redirects to ' : ''}could not be written to the log, so it was not requested.`);
      if (refusal) throw new SaveWebPageError(refusal);
    };
    const page = await fetchWeb(wanted, {accept: 'text/html, application/xhtml+xml', types: ['text/html', 'application/xhtml+xml'], maxBytes: MAX_PAGE_BYTES, timeoutMs: PAGE_MS, before, goOn});
    const article = await readArticleApart({bytes: page.bytes, charset: page.charset, url: page.url});
    return await storeArticle(article, wanted, input, database, context, fetchWeb);
  } finally {
    running -= 1;
  }
}

/** Put an article into an empty row that has its address. Null when the row is no longer empty. */
async function fillRow(row: Found, article: Article, data: PageSnapshot, values: Record<string, unknown>, database: StoredDatabase, client: DataClient): Promise<string[] | null> {
  let blank = true;
  await modifyPage(client, row.id, (latest) => {
    blank = isBlank(latest.data);
    // Saving it unchanged is not needed, so leave through the error.
    if (!blank) throw new SaveWebPageError('');
    return {id: latest.id, name: latest.name?.trim() ? latest.name : article.title, data};
  }).catch((error: unknown) => {
    if (blank) throw error;
  });
  if (!blank) return null;
  // What someone typed in a column stays.
  const current = (await client.listRows(database.id)).find(({id}) => id === row.id)?.properties ?? {};
  const added = Object.fromEntries(Object.entries(values).filter(([column]) => [undefined, null, ''].includes(current[column] as string | undefined | null)));
  if (Object.keys(added).length) await client.updateRow(database.id, row.id, {properties: added});
  return Object.keys(added);
}

async function storeArticle(article: Article, asked: string, input: SaveWebPageInput, database: StoredDatabase | null, context: SaveWebPageContext, fetchWeb: WebFetch): Promise<string> {
  const {client, writePolicy, propose, createRow} = context;
  const goOn = goOnUnless(context.stopped);
  const saved = today();
  const data = snapshotOf(article, saved);
  const values = database ? columnValues(database, {url: article.url, author: article.author, site: article.site, published: article.published, saved}) : {};
  // Nobody has looked at the page yet. So whoever the parent is shared with gets it only where agents may change that page right away.
  const under = input.parentId ? {parentId: input.parentId, ...((await writePolicy(input.parentId)) === 'direct' ? {} : {ownAccess: true as const})} : {};
  type Outcome = {answer: string} | {page: {id: string; name: string | null}; unchecked: boolean; filled: string[]; intoRow: boolean; note?: string};
  // Looked up again: the page may have led to another address than the one asked for.
  const outcome = await oneAtATime(addressKey(article.url), async (): Promise<Outcome> => {
    let found = await findSaved(client, article.url, database);
    if ((!found || found === 'unknown') && addressKey(asked) !== addressKey(article.url)) found = await findSaved(client, asked, database) ?? found;
    if (found && found !== 'unknown') {
      if (found.as !== 'bookmark' || !database) return {answer: notSaved(found)};
      // The row may follow the library, and its database be set to Suggest.
      if ((await writePolicy(found.id)) !== 'direct' || (await writePolicy(database.pageId)) !== 'direct') {
        // Who may not read the suggestions there can still make one.
        const waiting = (await client.listSuggestions(found.id, 'open').catch(() => [])).some(({payload}) => JSON.stringify(payload).includes(JSON.stringify(article.url)));
        await goOn();
        return {answer: waiting ? `The article for the row ${quoted(found.name)} (page ${found.id}) is waiting for review already. Nothing was changed.` : [
          `The row ${quoted(found.name)} has that address and is still empty. ${await propose(found, blocksFor(article, saved))}`,
          'Its columns were left as they are.', ...lossesOf(article.notKept),
        ].join('\n')};
      }
      await goOn();
      const filled = await fillRow(found, article, data, values, database, client);
      if (!filled) return {answer: notSaved({...found, as: 'other'})};
      return {page: found, unchecked: false, filled, intoRow: true};
    }
    await goOn();
    const {row: {id, name}, note} = database
      ? await createRow(database, {name: article.title, properties: values, data})
      : {row: await client.savePage({name: article.title, data, ...under}), note: ''};
    return {page: {id, name}, unchecked: found === 'unknown', filled: Object.keys(values), intoRow: false, note};
  });
  if ('answer' in outcome) return outcome.answer;
  const {page, unchecked, filled, intoRow, note} = outcome;

  const pictures = pictureBlocks(data).length;
  const notKept = [...article.notKept];
  let kept = 0;
  if (pictures > 0) {
    let why = pictures === 1 ? 'it could not be copied' : 'they could not be copied';
    if ((await writePolicy(page.id)) === 'direct') {
      try {
        const result = await keepPictures(client, fetchWeb, goOn, page.id, data);
        kept = result.kept;
        const left = pictures - kept;
        why = result.otherKind === left ? 'the library doesn\'t store that kind of picture (SVG, for example)' : left === 1 ? 'it could not be copied' : 'they could not be copied';
      } catch (error) {
        why = error instanceof StoppedError ? `copying them was stopped: ${reason(error).replace(/\.$/, '')}` : `the copies could not be put on the page: ${reason(error)}`;
      }
    } else {
      why = 'agents may only suggest changes here, and putting copies on the page would be one';
    }
    if (kept < pictures) {
      const n = pictures - kept;
      notKept.unshift(`${n === 1 ? '1 picture is still a link' : `${n} pictures are still links`} to the original site, because ${why}.`);
    }
  }
  const facts = [
    article.author ? `Author: ${quoted(article.author)}` : 'Author: not stated on the page',
    `Site: ${quoted(article.site)}`,
    `Published: ${article.published ?? 'not stated on the page'}`,
    `Address: ${article.url}`,
    `Saved: ${saved}`,
  ];
  const columns = database?.schema.properties.filter(({id}) => filled.includes(id)).map(({name}) => name) ?? [];
  return [
    `Saved ${quoted(article.title)} ${intoRow ? 'into the empty row that had its address,' : 'as'} ${database ? `row ${page.id} of database ${quoted(database.name)}` : `page ${page.id}`}: ${article.blocks.length} blocks${kept ? `, ${kept} ${kept === 1 ? 'picture' : 'pictures'} copied into the library` : ''}.`,
    ...facts,
    ...(database ? [columns.length ? `Columns filled in: ${columns.join(', ')}.` : intoRow ? 'No empty column matched these facts. They are at the top of the page.' : 'No column matched these facts. They are at the top of the page.'] : []),
    ...(note ? [note.trim()] : []),
    ...(unchecked ? ['The library could not be searched, so this address may be saved twice.'] : []),
    ...lossesOf(notKept),
  ].join('\n');
}
