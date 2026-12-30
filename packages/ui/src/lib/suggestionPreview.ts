import * as Y from 'yjs';
import {
  buildMovePlan, COVER_GRADIENTS, isVerified, SELECT_COLORS, suggestionKind, SUGGESTION_SCOPE,
  type DataClient, type DatabaseProperty, type RowUpdate, type StoredPage, type StoredSuggestion,
} from '@book.dev/sdk';
import {openLegacyPage} from '@/blockeditor/legacyPage';
import {decodeSnapshot, docToJSON, TABLE_COL_PREFIX, TABLE_COLBG_PREFIX, TABLE_COLW_PREFIX, type BlockDocSnapshot, type BlockJSON, type TextRun} from '@/blockeditor/model';
import {COLUMN_TYPE} from '@/components/AgentApproval';
import {formatCellValue} from '@/components/database/databaseCells';
import {blockTypeLabel} from '@/components/history/VersionDiff';
import type {TKey} from '@/i18n';
import type {useTranslation} from '@/providers';
import {applyProposalToDoc, fitsItsPage, getBlockEditorDoc, newDatabaseSchema, schemaWithColumn, suggestionToProposal} from './aiBridge';
import {readPageCover} from './pageCover';
import {readPageTheme} from './pageTheme';
import {isBlank, shownName} from './shownName';

/**
 * What accepting a suggestion would do, told from the page as it is now and from what
 * would be carried out. The before and after that came with it, and its summary, are the
 * words of whoever filed it, so nothing here is taken from them.
 *
 * A change to the page's content is carried out on a copy, by the code that accepting
 * runs, and what differs is listed.
 */

export interface ChangeLine {
  sign: '-' | '+';
  text: string;
}

export type SuggestionPreview =
  /** What it does, and to what. `where`: the place of what is added. `loses`: something goes to the trash. */
  | {state: 'ready'; what: string; where?: string; lines: ChangeLine[]; loses?: boolean}
  /** What it names isn't on this page. */
  | {state: 'elsewhere'}
  /** What it was meant for is gone, has changed since, or is that way already. */
  | {state: 'nothing'; what: string};

export type PreviewClient = Pick<DataClient, 'getPage' | 'getDatabase' | 'listPages' | 'listRows' | 'getPageSharing'>;
type Translate = ReturnType<typeof useTranslation>['t'];

type Kind = NonNullable<ReturnType<typeof suggestionKind>>;

/** The short name of what accepting does. */
export function suggestionLabel(s: StoredSuggestion): TKey | null {
  const kind = suggestionKind(s.payload);
  if (!kind) return null;
  if (kind.startsWith('table_')) return 'review.table';
  const own: Partial<Record<Kind, TKey>> = {
    update_block: 'review.replace', append_blocks: 'review.insert', insert_blocks: 'review.insert', move_block: 'review.move',
    delete_block: 'common.delete', set_block_props: 'review.block', set_kit_value: 'review.block',
    set_page_theme: 'review.theme', set_page_appearance: 'review.theme', set_db_cell: 'review.set',
  };
  return own[kind] ?? (SUGGESTION_SCOPE[kind] === 'page' ? 'review.page' : 'review.database');
}

const EMPTY = '–';
const stable = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item) ?? '';
const same = (a: unknown, b: unknown): boolean => stable(a ?? null) === stable(b ?? null);
const blank = (value: unknown): boolean => value == null || value === '' || value === false || (Array.isArray(value) && value.length === 0);
const plain = (value: unknown): string => (blank(value) ? EMPTY : typeof value === 'string' ? value : stable(value));

/** The same for a setting, where being off is something to say. */
const raw = (value: unknown): string => (value == null || value === '' ? EMPTY : typeof value === 'string' ? value : stable(value));

/** One thing that has a name, before and after. */
const pair = (name: string, before: string, after: string): ChangeLine[] =>
  (before === after ? [] : [{sign: '-', text: `${name}: ${before}`}, {sign: '+', text: `${name}: ${after}`}]);

// ── The content of a page ────────────────────────────────────────────────────

/** The names of the pages that a text mentions. */
type Mentioned = ReadonlyMap<string, string | null>;

/** Where a link goes is part of what it says, and a mention shows the name of its page. */
const runsText = (runs: TextRun[] | undefined, mentioned: Mentioned, t: Translate): string =>
  (runs ?? []).map((run) => (run.a?.m ? t('review.mention', {page: mentioned.get(run.a.m)?.trim() || run.t}) : run.a?.a && run.a.a !== run.t ? `${run.t} (${run.a.a})` : run.t)).join('');

const NAMES: Partial<Record<string, TKey>> = {
  togglelist: 'slash.togglelist.label', todo: 'slash.todo.label', quote: 'slash.quote.label', callout: 'slash.callout.label',
  code: 'slash.code.label', chart: 'slash.chart.label', divider: 'slash.divider.label', table: 'slash.table.label', htmlArtifact: 'slash.htmlartifact.label',
  slider: 'slash.custom.slider.label', formula: 'slash.custom.formula.label', number: 'slash.custom.number.label', textfield: 'slash.custom.textfield.label',
  radio: 'slash.custom.radio.label', checklist: 'slash.custom.checklist.label', dropdown: 'slash.custom.dropdown.label', toggle: 'slash.custom.toggle.label',
  form: 'slash.custom.form.label', meeting: 'slash.custom.meeting.label',
};

/** The settings a block's name already tells. */
const TOLD: Partial<Record<string, string[]>> = {heading: ['level'], list: ['kind']};

/** The settings nobody misses, unless they are what changes. */
const USUAL: Partial<Record<string, Record<string, unknown>>> = {table: {header: true}};

function blockName(block: BlockJSON, t: Translate): string {
  if (block.type === 'heading') {
    const level = Number(block.props?.level ?? 1);
    return level === 1 ? t('slash.h1.label') : level === 2 ? t('slash.h2.label') : level === 3 ? t('slash.h3.label') : `${blockTypeLabel('heading')} ${level}`;
  }
  if (block.type === 'list') return t(block.props?.kind === 'number' ? 'slash.number.label' : 'slash.bullet.label');
  const key = NAMES[block.type];
  return key ? t(key) : blockTypeLabel(block.type);
}

/** Keys that only keep a table's rows and columns in order. */
const orders = (key: string): boolean => key === 'ord' || key === 'col' || key.startsWith(TABLE_COL_PREFIX);

interface Line {
  id: string;
  parent: string | null;
  type: string;
  /** What a reader sees of it, with its settings. */
  text: string;
  /** The same, with these settings said whatever they are. */
  say: (keys: string[]) => string;
  settings: Record<string, unknown>;
  /** A few of its words, to name it by. */
  name: string;
  /** All of it, except what is inside and has a line of its own. */
  all: string;
}

/** A document as lines, in reading order. A row of a table is one line. */
function documentLines(blocks: BlockJSON[], t: Translate, mentioned: Mentioned): Line[] {
  const runs = (of: TextRun[] | undefined): string => runsText(of, mentioned, t);
  const lines: Line[] = [];
  const add = (block: BlockJSON, parent: string | null, columns: Map<string, string>): void => {
    const row = block.type === 'row';
    const text = row
      ? (block.children ?? []).map((cell) => [runs(cell.text), ...(cell.children ?? []).map((inner) => runs(inner.text))].filter(Boolean).join(' ') || EMPTY).join(' | ')
      : runs(block.text);
    const settings = Object.fromEntries(Object.entries(block.props ?? {}).filter(([key]) => !orders(key)));
    const inside = block.type === 'table' ? new Map((block.children?.[0]?.children ?? []).map((cell, i) => [String(cell.props?.col), runs(cell.text) || String(i + 1)])) : columns;
    const setting = (key: string): string => {
      const column = [TABLE_COLBG_PREFIX, TABLE_COLW_PREFIX].find((prefix) => key.startsWith(prefix));
      return column ? inside.get(key.slice(column.length)) ?? key : key === 'bg' ? t('appearance.background') : key;
    };
    const named = block.type === 'paragraph' || row ? text : [blockName(block, t), text].filter(Boolean).join(': ');
    const words = [...(text || blockName(block, t))];
    const say = (keys: string[]): string => {
      const told = [...new Set([...Object.keys(settings).filter((key) => !blank(settings[key]) && !TOLD[block.type]?.includes(key) && settings[key] !== USUAL[block.type]?.[key]), ...keys])]
        .map((key) => `${setting(key)}: ${raw(settings[key])}`).join(', ');
      return [named || (told ? '' : EMPTY), told && `(${told})`].filter(Boolean).join(' ');
    };
    lines.push({
      id: block.id, parent, type: block.type, name: words.length > 60 ? `${words.slice(0, 59).join('')}…` : words.join(''),
      text: say([]), say, settings,
      all: stable([block.type, block.text ?? [], settings, row ? (block.children ?? []).map((cell) => [cell.text ?? [], cell.children ?? [], Object.entries(cell.props ?? {}).filter(([key]) => !orders(key))]) : []]),
    });
    if (!row) block.children?.forEach((child) => add(child, block.id, inside));
  };
  blocks.forEach((block) => add(block, null, new Map()));
  return lines;
}

/** In long text, a small change would be easy to miss. This keeps what is around it. */
function around(before: string, after: string): [string, string] {
  if (Math.max(before.length, after.length) <= 240) return [before, after];
  let start = 0;
  while (start < before.length && before[start] === after[start]) start += 1;
  let end = 0;
  while (end < Math.min(before.length, after.length) - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  const from = start > 80 ? before.lastIndexOf(' ', start - 40) + 1 || start - 40 : 0;
  const cut = (text: string): string => {
    const last = text.length - end;
    const space = text.indexOf(' ', last + 40);
    const to = end > 80 ? (space < 0 ? last + 40 : space) : text.length;
    return `${from ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
  };
  return [cut(before), cut(after)];
}

/** What has been moved, from two orders of the same things. When two swapped places, it is the one that was `meant`. */
function movedWithin(before: string[], after: string[], meant: unknown): string[] {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start += 1;
  if (start === before.length) return [];
  let end = before.length - 1;
  while (before[end] === after[end]) end -= 1;
  const ends = [...(before[end] === after[start] ? [before[end]] : []), ...(before[start] === after[end] ? [before[start]] : [])];
  if (ends.length) return [ends.find((id) => id === meant) ?? ends[0]];
  return before.slice(start, end + 1);
}

/** An emptied page gets an empty paragraph, which nobody proposed. */
const isFiller = (old: Line[], now: Line[]): boolean =>
  now.length === 1 && now[0].text === EMPTY && old.length > 0 && !old.some(({id}) => id === now[0].id);

/** Everything that differs between two states of a page. */
function documentChanges(old: Line[], now: Line[], t: Translate, meant?: unknown): ChangeLine[] {
  const oldById = new Map(old.map((line) => [line.id, line]));
  const nowById = new Map(now.map((line) => [line.id, line]));
  const changes: ChangeLine[] = [];
  // Without its table, a row is no longer shown.
  const removed = old.filter((line) => !nowById.has(line.id) || (line.type === 'row' && nowById.get(line.parent!)?.type !== 'table'));
  for (const line of removed) changes.push({sign: '-', text: line.text});
  for (const line of now) {
    const was = oldById.get(line.id);
    if (!was || was.all === line.all) continue;
    const set = [...new Set([...Object.keys(was.settings), ...Object.keys(line.settings)])]
      .filter((key) => !same(was.settings[key], line.settings[key]) && ![was, line].some(({type}) => TOLD[type]?.includes(key)));
    const held = (of: Line): string[] => set.filter((key) => of.settings[key] != null);
    const [said, says] = [was.say(held(was)), line.say(held(line))];
    if (said === says) {
      changes.push({sign: '+', text: `${says} (${t('history.diffFormattingChanged')})`});
    } else {
      const [from, to] = around(said, says);
      changes.push({sign: '-', text: from}, {sign: '+', text: to});
    }
  }
  const siblings = (lines: Line[], parent: string | null): Line[] => lines.filter((line) => line.parent === parent);
  const moved = new Set(now.filter((line) => oldById.has(line.id) && oldById.get(line.id)!.parent !== line.parent).map(({id}) => id));
  for (const parent of new Set(now.map((line) => line.parent))) {
    const stays = (lines: Line[]): string[] => siblings(lines, parent).filter(({id}) => oldById.get(id)?.parent === parent && nowById.get(id)?.parent === parent).map(({id}) => id);
    movedWithin(stays(old), stays(now), meant).forEach((id) => moved.add(id));
  }
  const place = (lines: Line[], byId: Map<string, Line>, id: string): string => {
    const line = byId.get(id)!;
    const beside = siblings(lines, line.parent);
    const previous = beside[beside.indexOf(line) - 1];
    const container = line.parent === null || line.type === 'row' ? null : byId.get(line.parent)!;
    return previous
      ? t('review.placeAfter', {block: line.name, previous: previous.name})
      : container ? t('review.placeIn', {block: line.name, container: container.name}) : t('review.placeFirst', {block: line.name});
  };
  for (const id of moved) changes.push({sign: '-', text: place(old, oldById, id)}, {sign: '+', text: place(now, nowById, id)});
  if (!isFiller(old, now)) for (const line of now) if (!oldById.has(line.id)) changes.push({sign: '+', text: line.text});
  return changes;
}

/** Where the things are that have been added, if they are all in one place. */
function addedWhere(old: Line[], now: Line[], t: Translate): string | undefined {
  if (isFiller(old, now)) return undefined;
  const known = new Set(old.map(({id}) => id));
  const places: string[] = [];
  for (const parent of new Set(now.map((line) => line.parent))) {
    if (parent !== null && !known.has(parent)) continue;
    const beside = now.filter((line) => line.parent === parent);
    beside.forEach((line, i) => {
      const previous = beside[i - 1];
      if (known.has(line.id) || (previous && !known.has(previous.id))) return;
      const container = parent === null ? undefined : now.find(({id}) => id === parent);
      if (!container && beside.slice(i).every(({id}) => !known.has(id))) places.push(t('review.addedLast'));
      else if (previous) places.push(t('review.addedAfter', {previous: shownName(previous.name)}));
      else places.push(container ? t('review.addedIn', {container: shownName(container.name)}) : t('review.addedFirst'));
    });
  }
  return places.length === 1 ? places[0] : undefined;
}

/** The pages that a document mentions, by their names now. */
async function mentionedIn(blocks: BlockJSON[], client: PreviewClient): Promise<Mentioned> {
  const ids = new Set<string>();
  const look = (block: BlockJSON): void => {
    block.text?.forEach((run) => { if (run.a?.m) ids.add(run.a.m); });
    block.children?.forEach(look);
  };
  blocks.forEach(look);
  return new Map(await Promise.all([...ids].map(async (id) => [id, (await client.getPage(id).catch(() => null))?.name ?? null] as const)));
}

/** A page as it is before any change: to try one on, and to compare with. */
interface PageBefore {
  update: Uint8Array;
  lines: Line[];
}

async function readBefore(client: PreviewClient, page: StoredPage, t: Translate): Promise<PageBefore> {
  const live = getBlockEditorDoc(page.id);
  const doc = live ?? (page.data.blockdoc
    ? decodeSnapshot(page.data.blockdoc as BlockDocSnapshot)
    : await openLegacyPage(page.id, page.data, (id) => client.getPage(id)));
  try {
    const [update, blocks] = [Y.encodeStateAsUpdate(doc), docToJSON(doc)];
    return {update, lines: documentLines(blocks, t, await mentionedIn(blocks, client))};
  } finally { if (doc !== live) doc.destroy(); }
}

/** What the cards beside a page read, each thing once. It is good for one moment: a later
 *  look at the page needs a new one. */
export interface PreviewRound {
  client: PreviewClient;
  before: (page: StoredPage) => Promise<PageBefore>;
}

export function previewRound(client: PreviewClient, t: Translate): PreviewRound {
  const once = <T>(read: (id: string) => Promise<T>): ((id: string) => Promise<T>) => {
    const known = new Map<string, Promise<T>>();
    return (id) => {
      const value = known.get(id) ?? read(id);
      known.set(id, value);
      return value;
    };
  };
  const pages = once(() => client.listPages());
  const reads: PreviewClient = {
    getPage: once((id) => client.getPage(id)), getDatabase: once((id) => client.getDatabase(id)),
    listRows: once((id) => client.listRows(id)), listPages: () => pages(''), getPageSharing: once(async (id) => client.getPageSharing(id)),
  };
  let before: Promise<PageBefore> | undefined;
  return {client: reads, before: (page) => (before ??= readBefore(reads, page, t))};
}

// ── Databases and what a page carries ────────────────────────────────────────

const DETAILS: Record<string, TKey> = {
  sys_icon: 'library.icon', sys_cover: 'appearance.cover', sys_fullwidth: 'appearance.fullWidth', sys_owner: 'properties.owner',
  sys_verification: 'properties.verification', sys_theme: 'review.theme', themeId: 'appearance.colorTheme', background: 'appearance.background', sidebar: 'appearance.sidebar',
};
const detailName = (key: string, t: Translate): string => (DETAILS[key] ? t(DETAILS[key]) : key);

function coverText(value: unknown, t: Translate): string {
  const cover = value as {kind?: string; css?: string} | null | undefined;
  const gradient = cover?.kind === 'gradient' && COVER_GRADIENTS.find(({css}) => css === cover.css);
  return gradient ? t(`appearance.gradient.${gradient.id}`) : plain(value);
}

/** A value in a page's details. Those made of several, like the theme, are told one by one. */
function detailChange(key: string, before: unknown, after: unknown, t: Translate): ChangeLine[] {
  if (same(before, after)) return [];
  if (key === 'sys_theme' || key === 'sys_fonts') {
    const [was, is] = [before, after].map((value) => (value && typeof value === 'object' ? value : {}) as Record<string, unknown>);
    const parts = [...new Set([...Object.keys(was), ...Object.keys(is)])].flatMap((part) => pair(detailName(part, t), plain(was[part]), plain(is[part])));
    if (parts.length) return parts;
  }
  const text = (value: unknown): string => {
    if (key === 'sys_cover') return coverText(value, t);
    if (key !== 'sys_verification' || !isVerified(value)) return plain(value);
    const {by} = value as {by?: string | null};
    return [t('properties.verified'), by && t('properties.verifiedBy', {name: by})].filter(Boolean).join(' ');
  };
  const [was, is] = [text(before), text(after)];
  // Said the same way, and yet not the same: then all of it.
  return was === is ? pair(detailName(key, t), stable(before), stable(after)) : pair(detailName(key, t), was, is);
}

/** What a column would show, and the bare value where that says nothing or leaves some out. */
async function cellText(client: PreviewClient, column: DatabaseProperty | undefined, value: unknown): Promise<string> {
  if (!column || blank(value)) return plain(value);
  if (column.type === 'relation' || column.type === 'dependency') {
    const ids = (Array.isArray(value) ? value : [value]).map(String);
    return (await Promise.all(ids.map(async (id) => (await client.getPage(id).catch(() => null))?.name || id))).join(', ');
  }
  const known = (id: unknown): boolean => !!column.options?.some((option) => option.id === id);
  if (column.type === 'multi_select' && !(Array.isArray(value) && value.every(known))) return stable(value);
  try { return formatCellValue(column, value) || plain(value); } catch { return stable(value); }
}

async function cellChanges(client: PreviewClient, columns: DatabaseProperty[], before: Record<string, unknown>, patch: Record<string, unknown>, t: Translate): Promise<ChangeLine[]> {
  return (await Promise.all(Object.entries(patch).map(async ([id, value]) => {
    if (same(before[id], value)) return [];
    const column = columns.find((item) => item.id === id);
    if (!column) return detailChange(id, before[id], value, t);
    const [was, is] = await Promise.all([cellText(client, column, before[id]), cellText(client, column, value)]);
    return was === is ? pair(column.name, stable(before[id]), stable(value)) : pair(column.name, was, is);
  }))).flat();
}

/** What there is to know about a column besides its name. These keys are said whatever they hold. */
function columnFacts(column: DatabaseProperty, t: Translate, keys: string[] = []): Map<string, string> {
  const facts = new Map<string, string>();
  const type = COLUMN_TYPE[column.type as keyof typeof COLUMN_TYPE];
  for (const [key, value] of Object.entries({...Object.fromEntries(keys.map((key) => [key, undefined])), ...column})) {
    if (key === 'id' || key === 'name' || (blank(value) && !keys.includes(key))) continue;
    if (key === 'type') facts.set(t('review.columnType'), type ? t(type) : column.type);
    else if (key === 'options') facts.set(t('review.columnOptions'), (column.options ?? []).map((option) => option.label).join(', '));
    else facts.set(key, raw(value));
  }
  return facts;
}
const columnLine = (column: DatabaseProperty, t: Translate): string => {
  const facts = [...columnFacts(column, t)].map(([key, value]) => (key === t('review.columnType') ? value : `${key}: ${value}`));
  return `${column.name} (${facts.join(', ')})`;
};

/** What the list of its options doesn't tell. Rows hold an option by its id, so one that goes leaves them empty. */
async function optionChanges(client: PreviewClient, databaseId: string, was: DatabaseProperty, now: DatabaseProperty, t: Translate): Promise<{lines: ChangeLine[]; loses: boolean}> {
  const kept = new Map((now.options ?? []).map((option) => [option.id, option]));
  const gone = (was.options ?? []).filter(({id}) => !kept.has(id));
  const rows = gone.length ? await client.listRows(databaseId) : [];
  const uses = (id: string): number => rows.filter(({properties}) => { const value = properties[was.id]; return Array.isArray(value) ? value.includes(id) : value === id; }).length;
  const named = (option: string): string => t('review.optionName', {option});
  const color = (value: unknown): string => { const known = SELECT_COLORS.find((item) => item === value); return known ? t(`menu.colour.${known}`) : raw(value); };
  const lines: ChangeLine[] = [];
  let loses = false;
  for (const {id, label} of gone) {
    const count = uses(id);
    loses ||= count > 0;
    lines.push({sign: '-', text: t('review.removesOption', {option: t(`agent.change.option${count === 0 ? 'Unused' : count === 1 ? 'Row' : 'Rows'}`, {option: named(label), count})})});
  }
  for (const old of was.options ?? []) {
    const option = kept.get(old.id);
    if (!option) continue;
    if (old.label !== option.label) lines.push({sign: '+', text: t('review.renamesOption', {from: named(old.label), to: named(option.label)})});
    if (old.color !== option.color) lines.push(...pair(t('review.optionColor', {option: named(option.label)}), color(old.color), color(option.color)));
    if (old.group !== option.group) lines.push(...pair(`${option.label}, group`, raw(old.group), raw(option.group)));
  }
  return {lines, loses};
}

/** How many pages are inside one, at any depth. */
function pagesInside(pages: Array<{id: string; parentId: string | null}>, id: string): number {
  const found = new Set([id]);
  for (let size = 0; size !== found.size;) {
    size = found.size;
    for (const page of pages) if (page.parentId && found.has(page.parentId)) found.add(page.id);
  }
  return found.size - 1;
}

// ── One suggestion ───────────────────────────────────────────────────────────

/** Rejects when something couldn't be read: then nobody knows yet what it would do. */
export async function previewSuggestion({client, before}: PreviewRound, s: StoredSuggestion, t: Translate): Promise<SuggestionPreview> {
  const p = suggestionToProposal(s);
  const {payload} = p;
  if (!(await fitsItsPage(client, p))) return {state: 'elsewhere'};
  const page = await client.getPage(s.pageId);
  if (!page) return {state: 'elsewhere'};
  const named = (name: unknown, longest?: number): string => shownName(typeof name === 'string' && !isBlank(name) ? name : t('common.untitled'), longest);
  const here = named(page.name);
  const outcome = (what: string, lines: ChangeLine[], loses?: boolean): SuggestionPreview =>
    (lines.length ? {state: 'ready', what, lines, ...(loses ? {loses} : {})} : {state: 'nothing', what});
  const patch = (payload.patch && typeof payload.patch === 'object' ? payload.patch : {}) as RowUpdate & {name?: string | null};

  if (SUGGESTION_SCOPE[p.kind] === 'new-database') {
    const columns = newDatabaseSchema(p).properties;
    return {state: 'ready', what: t('review.createDatabase', {name: named(String(payload.title), Infinity), page: here}), lines: columns.map((column) => ({sign: '+', text: columnLine(column, t)}))};
  }
  if (SUGGESTION_SCOPE[p.kind] === 'database' || SUGGESTION_SCOPE[p.kind] === 'row') {
    const database = await client.getDatabase(String(payload.databaseId));
    if (!database) return {state: 'elsewhere'};
    const inDatabase = named(database.name || page.name);
    if (p.kind === 'update_database') {
      const what = t('agent.change.renameDatabase', {from: inDatabase, to: named(patch.name, Infinity)});
      return typeof patch.name !== 'string' || patch.name === database.name ? {state: 'nothing', what} : {state: 'ready', what, lines: []};
    }
    if (p.kind === 'create_property' || p.kind === 'update_property') {
      const columns = database.schema.properties;
      let changed: ReturnType<typeof schemaWithColumn> | null = null;
      try { changed = schemaWithColumn(p, database.schema); } catch { /* It has changed since. */ }
      const now = changed?.schema.properties.find((item) => item.id === changed.id);
      const was = changed && columns.find((item) => item.id === changed.id);
      if (!now) return {state: 'nothing', what: t('review.changeColumns', {database: inDatabase})};
      if (!was) return {state: 'ready', what: t('agent.change.addColumn', {column: named(now.name, Infinity), database: inDatabase}), lines: [{sign: '+', text: columnLine(now, t)}]};
      const differs = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((key) => key !== 'type' && key !== 'options' && !same(was[key as keyof DatabaseProperty], now[key as keyof DatabaseProperty]));
      const [before, after] = [columnFacts(was, t, differs), columnFacts(now, t, differs)];
      const options = await optionChanges(client, database.id, was, now, t);
      const lines = [
        ...pair(t('library.name'), was.name, now.name),
        ...[...new Set([...before.keys(), ...after.keys()])].flatMap((key) => pair(key, before.get(key) ?? EMPTY, after.get(key) ?? EMPTY)),
        ...options.lines,
      ];
      return outcome(t('review.changeColumn', {column: named(was.name), database: inDatabase}), lines.length || same(was, now) ? lines : pair(was.name, stable(was), stable(now)), options.loses);
    }
    const row = await client.getPage(String(payload.rowId));
    if (!row) return {state: 'elsewhere'};
    if (p.kind === 'delete_row') {
      const pages = pagesInside(await client.listPages(), row.id);
      return {state: 'ready', loses: true, lines: [], what: t(`agent.change.trashRow${pages === 0 ? '' : pages === 1 ? 'Page' : 'Pages'}`, {row: t('agent.change.rowName', {name: named(row.name)}), database: inDatabase, pages})};
    }
    const cells = p.kind === 'set_db_cell' ? {[String(payload.propertyId)]: payload.value} : patch.properties ?? {};
    return outcome(t('review.changeRow', {row: named(row.name), database: inDatabase}), [
      ...(p.kind === 'update_row' && patch.name !== undefined ? pair(t('library.name'), plain(row.name), plain(patch.name)) : []),
      ...await cellChanges(client, database.schema.properties, row.properties ?? {}, cells, t),
    ]);
  }

  if (p.kind === 'show_row') {
    if (!page.databaseId) return {state: 'elsewhere'};
    // Older servers don't say, and neither do others to somebody who can't show the row.
    const also = (await client.getPageSharing(page.id).catch(() => null))?.wouldReach;
    const [first, rest] = [(also?.names ?? []).slice(0, 3), (also?.names ?? []).slice(3)];
    const names = first.map((name) => shownName(name)).join(t('sharePages.comma'));
    const more = rest.length + (also?.more ?? 0);
    const what = names ? t(more ? 'sharePages.rowAlsoMore' : 'sharePages.rowAlso', {names, n: more})
      : more ? t(more === 1 ? 'sharePages.rowAlsoOne' : 'sharePages.rowAlsoMany', {n: more}) : t('review.showRow');
    return {state: 'ready', what, lines: []};
  }
  if (p.kind === 'move_page') {
    const pages = await client.listPages();
    const move = payload.move as {parentId: string | null; afterId?: string; index?: number};
    const parent = named(pages.find(({id}) => id === move.parentId)?.name);
    let order: string[];
    try {
      order = buildMovePlan(pages, {pageId: page.id, parentId: move.parentId, position: move.afterId !== undefined ? {afterId: move.afterId} : move.index !== undefined ? {index: move.index} : undefined}).orderedIds;
    } catch { return {state: 'nothing', what: t(move.parentId === null ? 'agent.change.moveTop' : 'agent.change.moveInto', {page: here, parent})}; }
    const next = order[order.indexOf(page.id) + 1];
    const stays = (page.parentId ?? null) === move.parentId;
    const key = stays ? (next ? 'moveBefore' : 'moveLast') : move.parentId === null ? (next ? 'moveTopBefore' : 'moveTop') : next ? 'moveIntoBefore' : 'moveInto';
    const what = t(`agent.change.${key}`, {page: here, parent, before: named(pages.find(({id}) => id === next)?.name)});
    const now = pages.filter((item) => (item.parentId ?? null) === move.parentId).map(({id}) => id);
    return stays && same(now, order) ? {state: 'nothing', what} : {state: 'ready', what, lines: []};
  }
  if (p.kind === 'set_page_theme') {
    const theme = readPageTheme(page.id) ?? {};
    const cover = COVER_GRADIENTS.find(({id}) => id === payload.coverGradientId);
    return outcome(t('review.changeLook', {page: here}), [
      ...(payload.theme && typeof payload.theme === 'object' ? detailChange('sys_theme', theme, {...theme, ...payload.theme}, t) : []),
      ...(cover ? detailChange('sys_cover', readPageCover(page.id), {kind: 'gradient', css: cover.css}, t) : []),
    ]);
  }
  if (p.kind === 'set_page_appearance' || p.kind === 'set_page_properties') {
    const properties = (payload.properties && typeof payload.properties === 'object' ? payload.properties : {}) as Record<string, unknown>;
    // The page may itself be a row, and then its columns have names.
    const columns = page.databaseId && Object.keys(properties).some((key) => !DETAILS[key]) ? (await client.getDatabase(page.databaseId).catch(() => null))?.schema.properties ?? [] : [];
    return outcome(t(p.kind === 'set_page_appearance' ? 'review.changeLook' : 'review.changeDetails', {page: here}), await cellChanges(client, columns, page.properties ?? {}, properties, t));
  }

  const does: Partial<Record<Kind, TKey>> = {
    update_block: 'review.changeText', append_blocks: 'review.addBlocks', insert_blocks: 'review.addBlocks', move_block: 'review.moveBlock',
    delete_block: 'review.removeBlock', set_block_props: 'review.changeBlock', set_kit_value: 'review.changeBlock',
  };
  const what = t(does[p.kind] ?? 'review.changeTable', {page: here});
  const {update, lines} = await before(page);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, update);
    try { applyProposalToDoc(doc, p); } catch { return {state: 'nothing', what}; }
    const after = docToJSON(doc);
    const now = documentLines(after, t, await mentionedIn(after, client));
    const preview = outcome(what, documentChanges(lines, now, t, payload.rowId ?? payload.blockId));
    const where = addedWhere(lines, now, t);
    return preview.state === 'ready' && where ? {...preview, where} : preview;
  } finally { doc.destroy(); }
}
