import type {Context, MiddlewareHandler} from 'hono';
import {DEVICE_MARK_HEADER, DOOR_CALL_HEADER, FORWARDED_HEADER, LOCAL_OWNER_HEADER, type DeviceRefusal} from '@book.dev/sdk';
import type {AppEnv} from './appEnv';
import {deviceMayCall, DeviceStopped} from './devices';
import {isDoorCall, isPlainTarget, readDeviceMark} from './doorMark';
import {fromThisComputer} from './networkView';
import {HOST_BRIDGE_HEADER, type Fetch} from './portKey';
import {IDENTITY_HEADER, IDENTITY_QUERY} from './principal';
import type {PageStore} from './store';
import {whileAllowed} from './whileAllowed';

/**
 * The library's side of the door that other computers come in by (see `devices.ts`).
 *
 * The desktop app holds the door: it knows which key the other computer proved, and marks the
 * request with it (`doorMark.ts`). A request with a mark is that device's or nobody's. It is
 * never a visitor's and never the owner's, whatever else it carries.
 */
export interface Door {
  readonly secret: Uint8Array;
  /** The fingerprint of the app's own key. Null until the door says it, which opens the door. */
  key: string | null;
}

/** What a listener passes with each request where marks count: only the one that the app uses. */
export interface DoorEnv {
  door?: 'socket' | 'port';
}

/** Wrap an app's `fetch` for that listener. On a port, both ends have to be on this computer. */
export const takesMarks = (fetch: Fetch, door: 'socket' | 'port'): Fetch =>
  (request, env) => fetch(request, {...env, door} satisfies DoorEnv);

const WHY: Record<DeviceRefusal | 'device-mark' | 'door-not-started' | 'device-again', {status: 401 | 403 | 503; error: string}> = {
  'device-again': {status: 503, error: 'who uses this computer was being settled; ask again'},
  'device-mark': {status: 401, error: 'this request didn\'t come in the way it says'},
  'door-not-started': {status: 503, error: 'the library doesn\'t know yet which app holds it'},
  'device-unknown': {status: 401, error: 'this computer may not connect to the library'},
  'device-removed': {status: 401, error: 'the library no longer lets this computer connect'},
  'device-person-gone': {status: 403, error: 'whoever uses this computer no longer has access to the library'},
  'device-owner-changed': {status: 403, error: 'the library has another owner'},
  'device-owner-signed-out': {status: 403, error: 'the owner of the library is signed out'},
  'device-no-owner': {status: 403, error: 'the library has no owner'},
  'device-not-here': {status: 403, error: 'this is only done on the computer that keeps the library'},
};

export const refuse = (c: Context<AppEnv>, code: keyof typeof WHY): Response =>
  c.json({error: WHY[code].error, code}, WHY[code].status, {'cache-control': 'no-store', ...(code === 'device-again' && {'retry-after': '1'})});

/** The answer to a device that asks for something within a route it may use. */
export const notForDevices = (c: Context<AppEnv>): Response => refuse(c, 'device-not-here');

/** What only the door asks for. Letting a computer in also takes the owner's own app. */
const DOOR_CALLS = /^(?:POST \/api\/door\/start|GET \/api\/door|GET \/api\/door\/devices\/[^/]+|POST \/api\/devices)$/;
const START = 'POST /api/door/start';
const LET_IN = 'POST /api/devices';
/** More than any of them needs. */
const CALL_LIMIT = 4096;

const isWrite = (method: string): boolean => method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
/** Writes that change nothing anybody keeps: who is on a page, a question that is sent, and a
 *  look at what is missing. */
const NO_EDIT = /\/(?:awareness|sync|search)$/;
/** Typing arrives in many small pieces. One entry a minute says as much. */
const NOTE_EVERY_MS = 60_000;
/** How often an answer on its way looks whether its device may still connect. It ends within a
 *  second of whatever ended that, and nothing that does has to know of the answers. */
const CHECK_EVERY_MS = 500;

/** The request line's own target, where marks count. Null elsewhere, and for one that the
 *  routes could read another way. */
function markedTarget(c: Context<AppEnv>): string | null {
  const env = c.env as (DoorEnv & {incoming?: {url?: string}}) | undefined;
  const target = env?.incoming?.url;
  if (!env?.door || target === undefined || (env.door === 'port' && !fromThisComputer(env))) return null;
  return isPlainTarget(target, new URL(c.req.url)) ? target : null;
}

/** Any other way to say who is asking. None goes with a mark. `own`: what the app puts on its
 *  own requests is fine. */
function carriesAnother(c: Context<AppEnv>, own = false): boolean {
  const query = new URL(c.req.url).searchParams;
  return [...(own ? [] : [LOCAL_OWNER_HEADER, HOST_BRIDGE_HEADER]), FORWARDED_HEADER, IDENTITY_HEADER, 'Authorization'].some((name) => c.req.header(name) !== undefined)
    || query.has(IDENTITY_QUERY) || query.has('token');
}

/** All of a small body, or null when it is larger than that. */
async function smallBody(request: Request): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    size += part.length;
    if (size > CALL_LIMIT) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/**
 * Ahead of everything else, the checks of the host and the origin included. Refuses a mark that
 * isn't the door's own, lets a device through that is allowed now to what devices may ask for,
 * and looks again once all of a change has arrived.
 */
export function deviceGuard(
  store: Pick<PageStore, 'devices'>,
  door: Door | undefined,
  /** Adds an entry to the edit log for a change that made none itself. */
  note: (c: Context<AppEnv>, what: string) => void,
): MiddlewareHandler<AppEnv> {
  const noted = new Map<string, number>();

  const fromDoor = async (c: Context<AppEnv>, call: string, presented: string, next: () => Promise<void>): Promise<Response | void> => {
    const target = markedTarget(c);
    if (!door || target === null || !DOOR_CALLS.test(call) || carriesAnother(c, call === LET_IN)) return refuse(c, 'device-mark');
    const body = await smallBody(c.req.raw).catch(() => null);
    if (!body || !isDoorCall(presented, door.secret, c.req.method, target, body)) return refuse(c, 'device-mark');
    if (door.key === null && call !== START) return refuse(c, 'door-not-started');
    c.set('doorCall', new TextDecoder().decode(body));
    return next();
  };

  return async (c, next) => {
    const presented = c.req.header(DEVICE_MARK_HEADER);
    const callFrom = c.req.header(DOOR_CALL_HEADER);
    // HEAD is answered by what answers GET.
    const call = `${c.req.method === 'HEAD' ? 'GET' : c.req.method} ${c.req.path}`;
    if (presented === undefined && callFrom === undefined) return DOOR_CALLS.test(call) ? refuse(c, 'device-mark') : next();
    if (presented === undefined) return fromDoor(c, call, callFrom!, next);
    const target = markedTarget(c);
    if (!door || target === null || callFrom !== undefined || carriesAnother(c)) return refuse(c, 'device-mark');
    const mark = readDeviceMark(presented, door.secret, c.req.method, target);
    if (mark === null) return refuse(c, 'device-mark');
    const {key} = door;
    if (key === null) return refuse(c, 'door-not-started');
    const standing = await store.devices.byKey(mark, key);
    if (!standing) return refuse(c, 'device-unknown');
    if (standing.refused) return refuse(c, standing.refused);
    if (!deviceMayCall(c.req.method, c.req.path)) return refuse(c, 'device-not-here');
    const {principal} = standing;
    const id = principal.assertion!.kid!;
    c.set('device', {id, principal});
    void store.devices.seen(id).catch(() => undefined);

    let ended = false;
    const {body} = c.req.raw;
    if (isWrite(c.req.method) && body) {
      const last = new TransformStream<Uint8Array, Uint8Array>({
        async flush(controller) {
          if (await store.devices.now(principal)) return;
          ended = true;
          controller.error(new DeviceStopped());
        },
      });
      c.req.raw = new Request(c.req.raw, {body: body.pipeThrough(last), duplex: 'half'} as RequestInit);
    }
    await next();
    ended ||= c.error instanceof DeviceStopped;
    if (ended || [401, 403, 404].includes(c.res.status)) {
      // Whoever uses it may have signed in for the first time meanwhile: then it is allowed, but
      // under their account, and only has to ask again.
      const now = await store.devices.byKey(mark, key);
      const why = !now ? 'device-unknown' : now.refused ?? (ended || now.principal.subject !== principal.subject ? 'device-again' : null);
      if (why) {
        void c.res.body?.cancel().catch(() => undefined);
        c.res = undefined;
        c.res = refuse(c, why);
        return;
      }
    }
    if (c.req.method === 'HEAD') {
      // Nobody reads what would follow.
      void c.res.body?.cancel().catch(() => undefined);
      c.res = new Response(null, c.res);
    } else if (c.res.body) {
      const still = async (): Promise<boolean> => {
        if (!await store.devices.now(principal)) return false;
        void store.devices.seen(id).catch(() => undefined);
        return true;
      };
      c.res = new Response(whileAllowed(c.res.body, still, CHECK_EVERY_MS), c.res);
    }
    if (!isWrite(c.req.method) || !c.res.ok || c.get('editNoted') || NO_EDIT.test(c.req.path)) return;
    const what = call;
    const at = Date.now();
    for (const [key, then] of noted) if (at - then >= NOTE_EVERY_MS) noted.delete(key);
    if (noted.has(`${id} ${what}`)) return;
    noted.set(`${id} ${what}`, at);
    note(c, what);
  };
}
