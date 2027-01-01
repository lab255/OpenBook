/**
 * Computers that the owner let connect to the library directly.
 *
 * What a device may do is read from here for every decision, never from the request: who uses
 * it, whether that person still has access, and whether the owner still has it in the list. A
 * library that is copied or restored elsewhere has none: each row belongs to the door (the
 * key of the app that let it in), and another computer has another.
 */
import {HTTPException} from 'hono/http-exception';
import {API, DEVICE_USES, type DeviceRefusal, type DeviceUse, type InstanceConfig, type LibraryDevice, type MemberRole, type Principal} from '@book.dev/sdk';
import type {Db} from './dbCore';
import {randomUUID} from './uuid';

/** The SHA-256 of a public key, in hex. */
const FINGERPRINT = /^[0-9a-f]{64}$/;
export const isFingerprint = (value: unknown): value is string => typeof value === 'string' && FINGERPRINT.test(value);

/** More computers than anybody has, and few enough to look through. */
export const DEVICE_LIMIT = 50;
const NAME_LENGTH = 60;
/** How long after its last request a device still counts as being here. */
const ACTIVE_MS = 2 * 60_000;
const SEEN_EVERY_MS = 60_000;

/** Setting: the account that is signed in on the computer with the library. Devices get in only
 *  while that is the owner's, so a library that was never told lets none in. */
const OWNER_HERE_KEY = 'devicesOwner';

/** Setting: which list of devices this is, renewed by the database with every change to it. */
const LIST_KEY = 'devicesList';
/** Whether every start ends what was let in before, as if the library had been put back from a
 *  copy. Without it, an older copy on the same computer keeps its devices if none was added or
 *  removed since. */
const PAIR_AGAIN_AFTER_RESTORE: boolean = false;

/** A name from elsewhere as plain text: on one line, without characters that hide or reorder it. */
export const plainName = (value: unknown): string =>
  typeof value === 'string' ? [...value.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, NAME_LENGTH).join('').trim() : '';

/** Whom pages are shared with for somebody who has nothing here but their computer. */
export const deviceSubject = (id: string): string => `device:${id}`;

/** The same for whoever reads what somebody wrote: which computer it came from isn't said. */
export const withoutDevice = <T extends string | null>(subject: T): T | 'device' => (subject?.startsWith(deviceSubject('')) ? 'device' : subject);

/** Whom a device is for. `person` is one of those who have access: the id of a member, the
 *  account, or the address that a page is shared with. */
export type DeviceFor = {me: true} | {person: string} | {new: string};

export interface NewDevice {
  /** The key of the other computer. */
  key: string;
  /** The key of the app that lets it in. */
  door: string;
  /** What the other computer calls itself. */
  name: string;
  for: DeviceFor;
}

interface DeviceRow {
  id: string;
  name: string;
  used_by: DeviceUse;
  subject: string | null;
  email: string | null;
  issuer: string | null;
  person_name: string;
  created_at: Date | string;
  last_seen_at: Date | string | null;
  ended_at: Date | string | null;
  ended_by: 'removed' | 'person-gone' | 'owner-changed' | null;
}
const COLS = 'id, name, used_by, subject, email, issuer, person_name, created_at, last_seen_at, ended_at, ended_by';

/** What the library says about a device at this moment. */
export interface DeviceStanding {
  refused: Exclude<DeviceRefusal, 'device-unknown' | 'device-not-here'> | null;
  principal: Principal;
  use: DeviceUse;
  /** The role that whoever uses it has in the library, for what it says about pages. */
  role: MemberRole | null;
  /** Whether pages shared with its address count. */
  emailCounts: boolean;
}

const iso = (value: Date | string): string => new Date(value).toISOString();

/** Why no device can be let in now. */
export class NoDeviceNow extends Error {
  constructor(readonly code: 'device-no-owner' | 'device-owner-signed-out') {
    super(code);
  }
}

/** A change that stopped because its device may no longer make it, or has to ask again under the
 *  account of whoever uses it. The guard in `deviceRequest.ts` says which. */
export class DeviceStopped extends HTTPException {
  constructor() {
    super(401, {message: 'the device may no longer connect'});
  }
}

const isDeadlock = (error: unknown): boolean => (error as {code?: string} | null)?.code === '40P01';

/** Rows that a device's change holds. Where somebody waits for something that the change holds,
 *  and has these, they go first. */
const heldRows = <T>(tx: Db, sql: string, params: unknown[]): Promise<T[]> =>
  tx.query<T>(sql, params).catch((error: unknown) => { throw isDeadlock(error) ? new DeviceStopped() : error; });

/** The database, for what a device changes: each transaction ends with `last`. */
export const endingWith = (db: Db, last: (tx: Db) => Promise<void>): Db => ({
  query: (text, params) => db.query(text, params),
  begin: (run, options) => db.begin(async (tx) => {
    const done = await run(tx);
    await last(tx);
    return done;
  }, options),
  close: () => db.close(),
});

export class Devices {
  constructor(
    private readonly db: Db,
    private readonly config: (db: Db) => Promise<InstanceConfig>,
    /** Called after a change that can end what a device may do. */
    private readonly changed: () => void,
  ) {}

  /** Lets a computer in. One that was here before, under the same key, starts anew. */
  async add(input: NewDevice): Promise<LibraryDevice> {
    if (!isFingerprint(input.key) || !isFingerprint(input.door)) throw new HTTPException(400, {message: 'a device needs the fingerprints of both keys'});
    const whom = Object(input.for) as Partial<Record<DeviceUse, unknown>>;
    const [use, ...others] = DEVICE_USES.filter((one) => whom[one] !== undefined);
    if (!use || others.length || (use === 'me' ? whom.me !== true : typeof whom[use] !== 'string')) {
      throw new HTTPException(400, {message: 'for must be {"me": true}, {"person": "..."} or {"new": "..."}'});
    }
    const name = plainName(input.name);
    const personName = use === 'new' ? plainName(whom.new) : '';
    if (!name || (use === 'new' && !personName)) throw new HTTPException(400, {message: 'a device needs a name, and so does somebody new'});
    const row = await this.change(async (tx) => {
      // Holds the owner and the members still, as for any other grant.
      await tx.query('SELECT 1 FROM settings WHERE key IN (\'instance\', $1) ORDER BY key FOR UPDATE', [OWNER_HERE_KEY]);
      await tx.query('SELECT 1 FROM members ORDER BY id FOR SHARE');
      const config = await this.config(tx);
      if (config.ownerSubject === undefined) throw new NoDeviceNow('device-no-owner');
      if ((await this.ownerHere(tx))?.subject !== config.ownerSubject) throw new NoDeviceNow('device-owner-signed-out');
      const person = use === 'me' ? {subject: config.ownerSubject, email: null, issuer: null}
        : use === 'new' ? {subject: null, email: null, issuer: null}
          : await this.person(tx, whom.person as string, config);
      for (const {id} of await tx.query<{id: string}>('SELECT id FROM devices WHERE key_id = $1 AND door = $2 AND ended_at IS NULL', [input.key, input.door])) await this.end(tx, id, input.door);
      const [{n}] = await tx.query<{n: number | string}>('SELECT count(*) AS n FROM devices WHERE door = $1 AND ended_at IS NULL', [input.door]);
      if (Number(n) >= DEVICE_LIMIT) throw new HTTPException(409, {message: 'too many devices; remove one first'});
      const [added] = await tx.query<DeviceRow>(
        `INSERT INTO devices (id, key_id, door, name, used_by, subject, email, issuer, person_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLS}`,
        [randomUUID(), input.key, input.door, name, use, person.subject, person.email, person.issuer, personName || await this.nameOf(tx, person.subject)],
      );
      return added;
    });
    this.changed();
    return this.shown(row, await this.standing(row));
  }

  /** Somebody who has access here already, as the library knows them. */
  private async person(tx: Db, person: string, config: InstanceConfig): Promise<{subject: string | null; email: string | null; issuer: string | null}> {
    const authority = config.emailAuthority ?? null;
    // What is shared with them can't end before this device is there to end with it.
    await tx.query('SELECT 1 FROM page_acl WHERE subject = $1 OR (lower(email) = lower($1) AND issuer = $2) ORDER BY page_id FOR SHARE', [person, authority]);
    const [known] = await tx.query<{subject: string | null; email: string | null; issuer: string | null}>(
      `SELECT subject, lower(email) AS email, issuer FROM (
         SELECT subject, email, issuer, 0 AS rank FROM members WHERE status IN ('active', 'invited')
           AND (id::text = $1 OR subject = $1 OR (lower(email) = lower($1) AND issuer = $2))
         UNION ALL SELECT subject, email, issuer, 1 FROM page_acl WHERE subject = $1 OR (lower(email) = lower($1) AND issuer = $2)
       ) known ORDER BY rank, email IS NULL LIMIT 1`,
      [person, authority],
    );
    if (!known || known.subject?.startsWith(deviceSubject(''))) throw new HTTPException(400, {message: 'nobody like that has access to this library'});
    if (known.subject === config.ownerSubject) throw new HTTPException(400, {message: 'the owner\'s own device is "me"'});
    // Only the one who vouches for the addresses here can have said whose this is.
    return known.email && known.issuer === authority ? known : {...known, email: null, issuer: null};
  }

  private async hasAccess(db: Db, {subject, email, issuer}: {subject: string | null; email: string | null; issuer: string | null}): Promise<boolean> {
    const [{some}] = await db.query<{some: boolean}>(
      `SELECT EXISTS (SELECT 1 FROM members WHERE status IN ('active', 'invited') AND (subject = $1 OR (subject IS NULL AND lower(email) = $2 AND issuer = $3)))
           OR EXISTS (SELECT 1 FROM page_acl WHERE subject = $1 OR (lower(email) = $2 AND issuer = $3)) AS some`,
      [subject, email, issuer],
    );
    return some;
  }

  /** An invitation counts for the owner's choice as it would once the person signed in. */
  private async role(db: Db, {subject, email, issuer}: DeviceRow): Promise<MemberRole | null> {
    const rows = await db.query<{role: MemberRole}>(
      `SELECT role FROM members WHERE status IN ('active', 'invited')
       AND ((email IS NULL AND subject = $1) OR (lower(email) = $2 AND issuer = $3 AND (subject IS NULL OR subject = $1)))`,
      [subject, email, issuer],
    );
    return rows.some(({role}) => role === 'admin') ? 'admin' : rows[0]?.role ?? null;
  }

  /** The device with this key at this door, the one allowed now before any that has ended. */
  async byKey(key: string, door: string): Promise<DeviceStanding | null> {
    if (!isFingerprint(key) || !isFingerprint(door)) return null;
    const [row] = await this.db.query<DeviceRow>(
      `SELECT ${COLS} FROM devices WHERE key_id = $1 AND door = $2 ORDER BY ended_at IS NOT NULL, ended_at DESC LIMIT 1`, [key, door],
    );
    if (row?.used_by === 'person' && !row.person_name && row.ended_at === null) {
      row.person_name = await this.nameOf(this.db, row.subject);
      if (row.person_name) await this.db.query('UPDATE devices SET person_name = $2 WHERE id = $1 AND person_name = \'\'', [row.id, row.person_name]);
    }
    return row ? this.standing(row) : null;
  }

  /** What an account was called when it last changed something while signed in, or `''`. */
  private async nameOf(db: Db, subject: string | null): Promise<string> {
    if (subject === null) return '';
    const [last] = await db.query<{author_name: string}>(
      'SELECT author_name FROM edit_log WHERE author_subject = $1 AND verified_via = \'jws\' AND author_name <> \'\' ORDER BY created_at DESC LIMIT 1', [subject],
    );
    return plainName(last?.author_name);
  }

  /** How things stand with the device behind a request or a stream, read anew. Null when what
   *  it came in as no longer fits. */
  async now(principal: Principal, config?: InstanceConfig): Promise<DeviceStanding | null> {
    if (principal.verifiedVia !== 'device' || !principal.assertion?.kid) return null;
    const [row] = await this.db.query<DeviceRow>(`SELECT ${COLS} FROM devices WHERE id::text = $1`, [principal.assertion.kid]);
    const standing = row ? await this.standing(row, config) : null;
    return standing && standing.refused === null && standing.principal.subject === principal.subject && standing.principal.email === principal.email ? standing : null;
  }

  /** What its app should offer, as {@link InstanceInfo.device}. */
  async reach(principal: Principal, config: InstanceConfig): Promise<{everyPage: boolean; member: boolean}> {
    const now = await this.now(principal, config);
    const everyPage = now?.use === 'me' || now?.role === 'admin';
    return {everyPage, member: everyPage || !!now?.role};
  }

  /** Holds it as it is until the change at hand is stored, or stops the change when it isn't
   *  what the request came in as any more, or the owner isn't signed in. */
  async hold(tx: Db, principal: Principal): Promise<void> {
    await this.holdOwner(tx);
    const [same] = await heldRows(tx,
      `SELECT 1 FROM devices WHERE id::text = $1 AND ended_at IS NULL AND COALESCE(subject, '${deviceSubject('')}' || id::text) = $2 FOR SHARE`,
      [principal.assertion?.kid ?? null, principal.subject]);
    if (!same) throw new DeviceStopped();
  }

  /** The part of {@link hold} about the owner. What locks more takes these first, in the order
   *  of {@link add}, then the members, then the device. Signing out holds nothing else. */
  async holdOwner(tx: Db): Promise<void> {
    const [here, library] = await heldRows<{subject: string | null}>(tx,
      `SELECT value->>CASE key WHEN 'instance' THEN 'ownerSubject' ELSE 'subject' END AS subject
       FROM settings WHERE key IN ('instance', $1) ORDER BY key FOR SHARE`, [OWNER_HERE_KEY]);
    if (!library || here.subject === null || here.subject !== library.subject) throw new DeviceStopped();
  }

  /** A change to the list. Where PostgreSQL stops it in favour of another that it waited for in
   *  a circle, it runs again, as a change to a page does. */
  private async change<T>(run: (tx: Db) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try { return await this.db.begin(run); }
      catch (error) { if (!isDeadlock(error) || attempt >= 2) throw error; }
    }
  }

  private async standing(row: DeviceRow, known?: InstanceConfig): Promise<DeviceStanding> {
    const config = known ?? await this.config(this.db);
    const {used_by: use, email, issuer} = row;
    const here = await this.ownerHere();
    const subject = use === 'new' ? deviceSubject(row.id) : row.subject ?? deviceSubject(row.id);
    const refused = async (): Promise<DeviceStanding['refused']> => {
      if (row.ended_by !== null) return `device-${row.ended_by}`;
      if (config.ownerSubject === undefined) return 'device-no-owner';
      if ((use === 'me') !== (row.subject === config.ownerSubject)) return 'device-owner-changed';
      if (here?.subject !== config.ownerSubject) return 'device-owner-signed-out';
      return use === 'person' && !(await this.hasAccess(this.db, row)) ? 'device-person-gone' : null;
    };
    return {
      refused: await refused(),
      use,
      role: use === 'person' ? await this.role(this.db, row) : null,
      emailCounts: use === 'person' && email !== null && issuer === (config.emailAuthority ?? null),
      principal: {
        // Everybody who opens a page sees this beside what was changed there. So it is never what
        // the computer is called, nor what the owner called somebody new.
        kind: 'user', subject, issuer: issuer ?? '', name: use === 'me' ? here?.name ?? '' : use === 'person' ? row.person_name : '', ...(email ? {email} : {}),
        verifiedVia: 'device', assertion: {kid: row.id},
      },
    };
  }

  private shown(row: DeviceRow, {refused, principal}: DeviceStanding): LibraryDevice {
    const seen = row.last_seen_at === null ? null : iso(row.last_seen_at);
    return {
      id: row.id, name: row.name, use: row.used_by, subject: principal.subject, email: row.email, personName: row.used_by === 'new' ? row.person_name : '',
      addedAt: iso(row.created_at), lastSeenAt: seen,
      active: refused === null && seen !== null && Date.now() - Date.parse(seen) < ACTIVE_MS,
      refused,
    };
  }

  /** Those that the owner let in at this door. */
  async list(door: string): Promise<LibraryDevice[]> {
    const rows = await this.db.query<DeviceRow>(`SELECT ${COLS} FROM devices WHERE door = $1 AND ended_at IS NULL ORDER BY created_at DESC, id`, [door]);
    return Promise.all(rows.map(async (row) => this.shown(row, await this.standing(row))));
  }

  /** Ends its access for good. Its key stays known, so that it can be told. */
  async remove(id: string, door: string): Promise<boolean> {
    const removed = await this.change((tx) => this.end(tx, id, door));
    if (removed) this.changed();
    return removed;
  }

  private async end(tx: Db, id: string, door: string): Promise<boolean> {
    const rows = await tx.query(
      `UPDATE devices SET ended_at = now(), ended_by = 'removed', subject = NULL, email = NULL, issuer = NULL
       WHERE id::text = $1 AND door = $2 AND ended_at IS NULL RETURNING id`, [id, door],
    );
    if (rows.length) await tx.query('DELETE FROM page_acl WHERE subject = $1', [deviceSubject(id)]);
    return rows.length > 0;
  }

  /**
   * The door is there, for the first time since the library started. `last` is the value of
   * {@link state} that the app kept. The library gets a new one with each change to who may
   * connect, so another one here means that this is an older copy of the library: whoever was
   * in it may have been removed since, and has to be let in again.
   */
  async start(door: string, last: string | null): Promise<void> {
    await this.change(async (tx) => {
      const [now] = await tx.query<{list: string}>('SELECT value->>\'id\' AS list FROM settings WHERE key = $1', [LIST_KEY]);
      if (!now || now.list !== last) {
        for (const {id} of await tx.query<{id: string}>('SELECT id FROM devices WHERE door = $1 AND ended_at IS NULL', [door])) await this.end(tx, id, door);
      }
      if (!now || PAIR_AGAIN_AFTER_RESTORE) await this.renewList(tx);
    });
    this.changed();
  }

  private async renewList(tx: Db): Promise<void> {
    await tx.query(
      `INSERT INTO settings (key, value) VALUES ($1, jsonb_build_object('id', gen_random_uuid()))
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [LIST_KEY],
    );
  }

  /** Whether any device may connect at all, and which list of them this is. */
  async state(door: string): Promise<{open: boolean; code?: DeviceRefusal | 'device-none'; list: string | null}> {
    const [{ownerSubject}, here, some, [row]] = await Promise.all([
      this.config(this.db), this.ownerHere(), this.db.query('SELECT 1 FROM devices WHERE door = $1 AND ended_at IS NULL LIMIT 1', [door]),
      this.db.query<{list: string}>('SELECT value->>\'id\' AS list FROM settings WHERE key = $1', [LIST_KEY]),
    ]);
    const code = ownerSubject === undefined ? 'device-no-owner' : here?.subject !== ownerSubject ? 'device-owner-signed-out' : !some.length ? 'device-none' : null;
    return {open: code === null, ...(code && {code}), list: row?.list ?? null};
  }

  /** What the door may tell a computer that has just proved its key. */
  async known(key: string, door: string): Promise<{state: 'allowed' | 'removed' | 'ended' | 'unknown'; id?: string}> {
    const standing = await this.byKey(key, door);
    if (!standing) return {state: 'unknown'};
    const {refused, principal} = standing;
    return {
      state: refused === 'device-removed' ? 'removed' : refused === 'device-person-gone' || refused === 'device-owner-changed' ? 'ended' : 'allowed',
      id: principal.assertion!.kid,
    };
  }

  /** Notes which account is signed in on the computer with the library, or that none is. Its
   *  name is what the owner's other computers go by. */
  async setOwnerHere(subject: string | null, name = ''): Promise<void> {
    if (subject === null) await this.db.query('DELETE FROM settings WHERE key = $1', [OWNER_HERE_KEY]);
    else {
      await this.db.query(
        'INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [OWNER_HERE_KEY, JSON.stringify({subject, name: plainName(name)})],
      );
    }
    this.changed();
  }

  private async ownerHere(db: Db = this.db): Promise<{subject: string | null; name: string | null} | null> {
    const [row] = await db.query<{subject: string | null; name: string | null}>('SELECT value->>\'subject\' AS subject, value->>\'name\' AS name FROM settings WHERE key = $1', [OWNER_HERE_KEY]);
    return row ?? null;
  }

  /** Notes that it was here, at most once a minute. */
  async seen(id: string): Promise<void> {
    await this.db.query(
      `UPDATE devices SET last_seen_at = now() WHERE id::text = $1
       AND (last_seen_at IS NULL OR last_seen_at < now() - ($2::bigint * interval '1 millisecond'))`, [id, SEEN_EVERY_MS],
    );
  }
}

/** Somebody who was known by their address has signed in: their devices follow the account. */
export const claimDevices = async (tx: Db, {subject, name}: Principal, email: string, issuer: string): Promise<void> => {
  await tx.query(
    'UPDATE devices SET subject = $1, person_name = $4 WHERE used_by = \'person\' AND subject IS NULL AND ended_at IS NULL AND lower(email) = $2 AND issuer = $3',
    [subject, email, issuer, plainName(name)],
  );
};

/**
 * Everything a device may ask for; each still applies the page's own access. Whatever isn't
 * here is refused, so a new route stays closed until somebody decides otherwise
 * (`access-route-inventory.json` holds the decision for every route, and a test compares).
 *
 * Left out is what belongs to managing: people, sharing, settings, AI and tools, extensions,
 * keys, file paths, export, import, backups, deleting for good, and the ledger.
 */
export const DEVICE_ROUTES: readonly string[] = [
  `GET ${API.health}`,
  `GET ${API.instance}`,
  `GET ${API.live}`,
  `GET ${API.stream}`,
  `POST ${API.aiSearch}`,
  // Pages
  `GET ${API.pages}`,
  `POST ${API.pages}`,
  `GET ${API.pages}/:id`,
  `PUT ${API.pages}/:id`,
  `PATCH ${API.pages}/:id`,
  `DELETE ${API.pages}/:id`,
  `PATCH ${API.pages}/:id/properties`,
  `POST ${API.pages}/:id/updates`,
  `POST ${API.pages}/:id/updates/apply`,
  `POST ${API.pages}/:id/sync`,
  `GET ${API.pages}/:id/awareness`,
  `POST ${API.pages}/:id/awareness`,
  `GET ${API.pages}/:id/stream`,
  `GET ${API.pages}/:id/access`,
  `GET ${API.pages}/:id/visibility`,
  `GET ${API.pages}/:id/agent-edits`,
  `GET ${API.pages}/:id/backlinks`,
  `GET ${API.pages}/:id/edits`,
  `GET ${API.pages}/:id/versions`,
  `GET ${API.pages}/:id/versions/:vid`,
  `POST ${API.pages}/:id/versions/:vid/restore`,
  `PUT ${API.pages}/:id/move`,
  `POST ${API.pages}/:id/restore`,
  `GET ${API.trash}`,
  `GET ${API.pageGraph}`,
  // Files
  `POST ${API.assets}`,
  `GET ${API.assets}/:id`,
  // Databases and forms on pages
  `GET ${API.pages}/:id/database`,
  'POST /api/databases',
  'GET /api/databases/:id',
  'PATCH /api/databases/:id',
  'DELETE /api/databases/:id',
  'GET /api/databases/:id/rows',
  'POST /api/databases/:id/rows',
  'PUT /api/databases/:id/rows/order',
  'PATCH /api/databases/:id/rows/:rowId',
  'POST /api/databases/:id/rows/:rowId/links',
  'GET /api/databases/:id/stream',
  `POST ${API.pages}/:pageId/forms/:formId/submissions`,
  `POST ${API.pages}/:pageId/forms/:formId/uploads`,
  // Comments and suggestions
  `GET ${API.pages}/:id/comments`,
  `POST ${API.pages}/:id/comments`,
  'DELETE /api/comments/:id',
  `GET ${API.pages}/:id/suggestions`,
  `POST ${API.pages}/:id/suggestions`,
  'PATCH /api/suggestions/:id',
  'DELETE /api/suggestions/:id',
  `GET ${API.pages}/:id/proposals`,
  `POST ${API.pages}/:id/proposals`,
  'GET /api/proposals/:id',
  'POST /api/proposals/:id/accept',
  'POST /api/proposals/:id/reject',
];

const ROUTES = DEVICE_ROUTES.map((route) => new RegExp(`^${route.replace(/:\w+/g, '[^/]+')}$`));

export const deviceMayCall = (method: string, path: string): boolean => {
  const call = `${method === 'HEAD' ? 'GET' : method} ${path}`;
  return ROUTES.some((route) => route.test(call));
};
