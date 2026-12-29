/**
 * Note search over page content: a lexical BM25 index that always works
 * (no model required), optionally reranked by embedding similarity when the
 * active AI provider can embed. Pure functions — the service wires them to
 * the store; tests drive them directly.
 *
 * Text extraction lives in the SDK ({@link snapshotText}) so the MCP server
 * and agent tools read pages the same way; re-exported here for existing
 * server-side imports.
 */
import {snapshotSegments as _snapshotSegments, type AiSearchResponse} from '@book.dev/sdk';
export {snapshotSegments, snapshotText} from '@book.dev/sdk';

// ── Tokenizing + chunking ────────────────────────────────────────────────────

export const tokenize = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 1);

/** Split text into overlapping chunks (embedding granularity + snippets). */
export function chunkText(text: string, size = 600, overlap = 100): string[] {
  if (text.length <= size) return text ? [text] : [];
  const chunks: string[] = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(at + size, text.length);
    // Prefer to break on a sentence/newline boundary near the end.
    if (end < text.length) {
      const slice = text.slice(at, end);
      const cut = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf('. '));
      if (cut > size * 0.5) end = at + cut + 1;
    }
    chunks.push(text.slice(at, end).trim());
    if (end >= text.length) break;
    at = Math.max(end - overlap, at + 1);
  }
  return chunks.filter(Boolean);
}

// ── BM25 ─────────────────────────────────────────────────────────────────────

export interface IndexedDoc {
  pageId: string;
  title: string;
  chunkIndex: number;
  text: string;
  /** The block this chunk's text came from (a `?block=` anchor for the hit).
   *  Absent for legacy pages / title-only docs. */
  blockId?: string;
  /** Optional embedding (hybrid mode). */
  embedding?: number[];
}

/**
 * Word counts and the average length are not kept here: they depend on who asks
 * ({@link bm25Scores}).
 */
export interface Bm25Index {
  docs: IndexedDoc[];
  tokens: string[][];
}

/** The pages a search may use, by id; `null` for all of them. */
export type SearchablePages = ReadonlySet<string> | null;

export function buildIndex(docs: IndexedDoc[]): Bm25Index {
  return {docs, tokens: docs.map((d) => tokenize(`${d.title} ${d.text}`))};
}

/** A live page row as stored: id, optional title, and the block-doc snapshot. */
export interface IndexablePage {
  id: string;
  name: string | null;
  data: unknown;
}

/** In a fixed order, which decides between equal scores. */
export const INDEXABLE_PAGES_SQL = 'SELECT id, name, data FROM pages WHERE deleted_at IS NULL ORDER BY created_at, id';

/**
 * Turn stored page rows into BM25 index docs. One doc per block chunk, so a hit
 * remembers the block it came from (`?block=` anchor); a title-only page still
 * gets a single empty doc so its name is findable. Shared by the server's
 * {@link AiService} and the in-webview {@link LocalSearchIndex} so both index
 * page content identically.
 */
export function pageRowsToDocs(rows: IndexablePage[]): IndexedDoc[] {
  const docs: IndexedDoc[] = [];
  for (const row of rows) {
    const data = typeof row.data === 'string' ? (JSON.parse(row.data) as never) : (row.data as never);
    const segments = _snapshotSegments(data);
    const title = row.name ?? 'Untitled';
    let chunkIndex = 0;
    for (const seg of segments) {
      for (const chunk of chunkText(seg.text)) {
        docs.push({pageId: row.id, title, chunkIndex: chunkIndex++, text: chunk, blockId: seg.blockId});
      }
    }
    // A title-only page (no body text) is still findable by its name — index a
    // single empty doc so buildIndex tokenizes the title. Skip a page with
    // neither text nor a name (nothing to match).
    if (chunkIndex === 0) {
      if (!row.name) continue;
      docs.push({pageId: row.id, title, chunkIndex: 0, text: ''});
    }
  }
  return docs;
}

/**
 * Collapse a ranked candidate list to one result per page (best chunk wins).
 * The list must come from {@link bm25Scores}, which already left out the pages
 * the caller may not open.
 * Shared by {@link AiService.search} and {@link LocalSearchIndex.search}.
 */
export function assembleSearchResults(
  index: Bm25Index,
  ranked: Array<{i: number; score: number}>,
  query: string,
  limit: number,
): AiSearchResponse['results'] {
  const seen = new Set<string>();
  const results: AiSearchResponse['results'] = [];
  for (const {i, score} of ranked) {
    const doc = index.docs[i];
    if (seen.has(doc.pageId)) continue;
    seen.add(doc.pageId);
    results.push({
      pageId: doc.pageId,
      title: doc.title,
      snippet: snippetFor(doc.text, query),
      ...(doc.blockId ? {blockId: doc.blockId} : {}),
      score: Math.round(score * 1000) / 1000,
    });
    if (results.length >= limit) break;
  }
  return results;
}

const K1 = 1.4;
const B = 0.75;

/**
 * BM25 score of the docs for a query; returns doc indices with scores > 0.
 *
 * Search ranks only pages the person may open: the word counts, the average
 * length and the scores all come from `pages`, so the answer is the one a
 * library with only those pages would give.
 */
export function bm25Scores(index: Bm25Index, query: string, pages: SearchablePages): Array<{i: number; score: number}> {
  const words = new Map([...new Set(tokenize(query))].map((word, at) => [word, at]));
  if (words.size === 0) return [];
  let n = 0;
  let length = 0;
  const df = new Array<number>(words.size).fill(0);
  const hits: Array<{i: number; counts: number[]}> = [];
  for (let i = 0; i < index.docs.length; i += 1) {
    if (pages && !pages.has(index.docs[i].pageId)) continue;
    const ts = index.tokens[i];
    n += 1;
    length += ts.length;
    let counts: number[] | undefined;
    for (const t of ts) {
      const at = words.get(t);
      if (at === undefined) continue;
      counts ??= new Array<number>(words.size).fill(0);
      if (counts[at] === 0) df[at] += 1;
      counts[at] += 1;
    }
    if (counts) hits.push({i, counts});
  }
  const avgLen = length / n;
  return hits.map(({i, counts}) => {
    let score = 0;
    counts.forEach((f, at) => {
      if (f === 0) return;
      const idf = Math.log(1 + (n - df[at] + 0.5) / (df[at] + 0.5));
      score += idf * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * index.tokens[i].length) / avgLen)));
    });
    return {i, score};
  }).sort((a, b) => b.score - a.score);
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na > 0 && nb > 0 ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

/** A short display snippet centred on the first query hit. */
export function snippetFor(text: string, query: string, width = 160): string {
  const tokens = tokenize(query);
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of tokens) {
    const hit = lower.indexOf(t);
    if (hit >= 0 && (at === -1 || hit < at)) at = hit;
  }
  if (at === -1) return text.slice(0, width).trim();
  const start = Math.max(0, at - Math.floor(width / 3));
  const out = text.slice(start, start + width).trim();
  return `${start > 0 ? '…' : ''}${out}${start + width < text.length ? '…' : ''}`;
}

// ── Task-list parsing (model output → clean strings) ─────────────────────────

/** Parse an LLM's task list: numbered/bulleted/JSON-array forms all accepted. */
export function parseTaskList(raw: string): string[] {
  const text = raw.trim();
  // JSON array (possibly fenced)?
  const jsonMatch = text.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const arr = JSON.parse(jsonMatch[0]) as unknown;
      if (Array.isArray(arr) && arr.every((x) => typeof x === 'string')) {
        return (arr as string[]).map((s) => s.trim()).filter(Boolean).slice(0, 20);
      }
    } catch {
      // fall through to line parsing
    }
  }
  return text
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim())
    .filter((line) => line.length > 2 && !/^(tasks?|steps?|here)/i.test(line))
    .slice(0, 20);
}
