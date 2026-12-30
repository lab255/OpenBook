/**
 * Finds and deletes the files that nothing uses. A file deleted by mistake is lost for good, so
 * whatever may use it keeps it: see {@link PLACES}.
 *
 * The embedded database does one thing at a time, and a library with a long history has a lot
 * to read. So everything is read once, however many files are in question, in small parts with
 * a pause after each. What was written meanwhile is read again in the transaction that deletes.
 *
 * That is safe only because nothing else gets to the embedded database during a transaction. On
 * an external Postgres, where this doesn't run, somebody could save a page between the last
 * reading and the delete. To run it there, that transaction must first lock every table in
 * `PLACES` against writes, and `form_uploads` and `asset_refs` too.
 */
import type {Db} from './dbCore';

/** `$1` is the grace period in milliseconds. */
const RECENT = 'now() - ($1::bigint * interval \'1 millisecond\')';

/** What can use a file, with the text that its id then stands in. Pages are here also when they
 *  are in the trash, and a decided suggestion for a while: the page is saved after it is accepted. */
const PLACES: Array<{table: string; key?: string; text: string; only?: string}> = [
  {table: 'pages', text: 'data::text || \' \' || properties::text'},
  {table: 'page_versions', text: 'data::text'},
  {table: 'databases', text: 'schema::text'},
  {table: 'suggestions', text: 'concat_ws(\' \', payload::text, target::text, after_text)', only: `(status = 'open' OR updated_at > ${RECENT})`},
  {table: 'proposals', text: 'content::text', only: 'status = \'open\''},
  {table: 'comments', text: 'body::text'},
  {table: 'settings', key: 'key', text: 'value::text'},
  {table: 'plugins', text: 'manifest::text || \' \' || files::text'},
];

/** Files past the grace period that no page has as its own, and no form is waiting to be sent
 *  with. A `held` one (migration 0041) only says that an agent uploaded the file there, which is
 *  no use of it after the grace period. */
const IN_QUESTION = `a.created_at <= ${RECENT} AND NOT EXISTS (
  SELECT 1 FROM asset_refs r WHERE r.asset_id = a.id AND (NOT r.held OR r.created_at > ${RECENT}))
  AND NOT EXISTS (SELECT 1 FROM form_uploads u WHERE u.asset_id = a.id)`;

/** How long reading one part may take, about: nothing else gets to the database meanwhile. */
const PART_MS = 50;
const ID_LENGTH = 64;

/** Marks the first four digits of each id, for {@link takeOff}. */
export function startsOf(ids: Iterable<string>): Uint8Array {
  const starts = new Uint8Array(0x10000);
  for (const id of ids) starts[parseInt(id.slice(0, 4), 16)] = 1;
  return starts;
}

/** Take the ids that stand in `digits` off the list, wherever they start, as in `%2f<id>`. Most
 *  starts are ruled out by four digits: a page can hold millions, and this must not take long. */
export function takeOff(unused: Set<string>, starts: Uint8Array, digits: string): void {
  let four = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const code = digits.charCodeAt(i);
    four = ((four << 4) | (code < 58 ? code - 48 : code - 87)) & 0xffff;
    if (i >= 3 && starts[four]) unused.delete(digits.slice(i - 3, i - 3 + ID_LENGTH));
  }
}

export interface UnusedAssets {
  reaped: number;
  bytes: number;
  ids: string[];
  /** For how many files the library was read. */
  checked: number;
}

export async function deleteUnusedAssets(db: Db, {graceMs, signal}: {graceMs: number; signal?: AbortSignal}): Promise<UnusedAssets> {
  const none = (checked: number): UnusedAssets => ({reaped: 0, bytes: 0, ids: [], checked});
  const unused = new Set((await db.query<{id: string}>(`SELECT a.id FROM assets a WHERE ${IN_QUESTION}`, [graceMs])).map(({id}) => id));
  const checked = unused.size;
  const starts = startsOf(unused);

  /** Take the files that are used off the list: everywhere, or in what was written `since`. */
  const read = async (from: Db, since: string | null, pause: boolean): Promise<void> => {
    for (const {table, key = 'id', text, only = 'TRUE'} of PLACES) {
      let rows = 20; // for each table: one of small rows says nothing about the next
      for (let last: string | null = null; ;) {
        if (unused.size === 0 || signal?.aborted) return;
        const start = Date.now();
        // `age` compares transactions whatever dates a row was given, as an import does.
        const [part]: Array<{last: string | null; hits: string[] | null}> = await from.query(
          `WITH part AS MATERIALIZED (
             SELECT * FROM ${table}
             WHERE $1::bigint IS NOT NULL AND ${only}
               AND ($2::text IS NULL OR age(xmin) <= age($2::text::xid8::xid))
               ${last === null ? '' : `AND ${key} > $3`}
             ORDER BY ${key} LIMIT ${rows})
           SELECT (SELECT ${key}::text FROM part ORDER BY ${key} DESC LIMIT 1) AS last,
             (SELECT array_agg(DISTINCT hit[1]) FROM part, regexp_matches(${text}, '[0-9a-f]{${ID_LENGTH},}', 'g') AS hit) AS hits`,
          [graceMs, since, ...(last === null ? [] : [last])],
        );
        for (const hit of part.hits ?? []) takeOff(unused, starts, hit);
        last = part.last;
        if (last === null) break;
        const took = Date.now() - start;
        rows = Math.min(1000, Math.max(1, Math.round(rows * Math.min(4, PART_MS / Math.max(1, took)))));
        if (pause) await new Promise((resolve) => setTimeout(resolve, took));
      }
    }
  };
  const now = async (): Promise<string> => (await db.query<{xid: string}>('SELECT pg_snapshot_xmin(pg_current_snapshot())::text AS xid'))[0].xid;

  if (checked === 0) return none(0);
  const first = await now();
  await read(db, null, true);
  // Once more for what was written during that, so that little is left for the transaction.
  const second = await now();
  await read(db, first, true);
  if (unused.size === 0 || signal?.aborted) return none(checked);
  return db.begin(async (tx) => {
    await read(tx, second, false);
    if (signal?.aborted) return none(checked);
    const gone = await tx.query<{id: string; size: number | string}>(
      `DELETE FROM assets a WHERE a.id = ANY($2) AND ${IN_QUESTION} RETURNING a.id, a.size`, [graceMs, [...unused]]);
    return {reaped: gone.length, bytes: gone.reduce((sum, {size}) => sum + (Number(size) || 0), 0), ids: gone.map(({id}) => id), checked};
  });
}
