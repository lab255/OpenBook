import type {Context, Hono} from 'hono';
import {API, type LibraryDevices} from '@book.dev/sdk';
import {requireInstanceOwner} from './access';
import type {AppEnv} from './appEnv';
import {isFingerprint, NoDeviceNow, type DeviceFor} from './devices';
import {refuse, type Door} from './deviceRequest';
import type {PageStore} from './store';

type LogEdit = (c: Context<AppEnv>, pageId: string | null, kind: string, summary?: string) => void;

/**
 * Whether the owner can also see and remove the connected computers when signed in elsewhere,
 * such as at the library's web address. Adding one stays on the computer with the library.
 */
const DEVICES_FROM_ELSEWHERE = false;

const NO_DOOR = {error: 'this app lets no other computers in', code: 'no-door'} as const;

/** The computers are the owner's alone: not an admin's, an agent's or another device's. */
export async function seesDevices(c: Context<AppEnv>, store: PageStore): Promise<boolean> {
  return !!c.get('localOwner') || (DEVICES_FROM_ELSEWHERE && await requireInstanceOwner(c, store).then(() => true, () => false));
}

const parse = (text: string | undefined): Record<string, unknown> => {
  try {
    return Object(JSON.parse(text ?? '')) as Record<string, unknown>;
  } catch {
    return {};
  }
};

/**
 * `PUT /api/instance {devicesOwner}`, sent by itself: which account is signed in on this
 * computer, or null for none. Said by the app that holds the library, over its own connection:
 * with the owner's sign-in when they are, and without when that ended.
 */
export async function setDevicesOwner(c: Context<AppEnv>, store: PageStore, door: Door | undefined, patch: Record<string, unknown>): Promise<Response> {
  const {devicesOwner: subject} = patch;
  if ((subject !== null && typeof subject !== 'string') || Object.keys(patch).length !== 1) return c.json({error: 'devicesOwner must be the owner\'s account or null, and sent by itself'}, 400);
  if (!c.get('localOwner')) return c.json({error: 'only the app that holds the library knows who is signed in there'}, 403);
  if (!door) return c.json(NO_DOOR, 404);
  const config = await store.getInstanceConfig();
  const principal = c.get('principal');
  if (subject !== null && (principal.verifiedVia !== 'jws' || principal.subject !== subject || config.ownerSubject !== subject)) {
    return c.json({error: 'whoever is signed in isn\'t the owner of this library'}, 403);
  }
  await store.devices.setOwnerHere(subject, principal.name);
  return c.json(config);
}

/** The log names a device by its id alone. */
export function mountDeviceRoutes(app: Hono<AppEnv>, store: PageStore, door: Door | undefined, logEdit: LogEdit): void {
  const {devices} = store;

  // ── What the door asks. Only its own calls get here (see `deviceGuard`). ──────────────────

  app.post('/api/door/start', async (c) => {
    const {door: key, list} = parse(c.get('doorCall'));
    if (!door || !isFingerprint(key) || (list != null && typeof list !== 'string')) return c.json({error: 'start needs the fingerprint of the door, and the last list'}, 400);
    if (door.key !== null && door.key !== key) return c.json({error: 'another door has started already', code: 'door-started'}, 409);
    if (door.key === null) await devices.start(key, list ?? null);
    door.key = key;
    return c.json(await devices.state(key));
  });

  app.get('/api/door', async (c) => c.json(await devices.state(door!.key!)));

  app.get('/api/door/devices/:key', async (c) => c.json(await devices.known(c.req.param('key'), door!.key!)));

  // ── Letting computers in, seeing them and removing them ──────────────────────────────────

  app.post(API.devices, async (c) => {
    await requireInstanceOwner(c, store);
    if (!c.get('localOwner')) return c.json({error: 'computers are only let in by the app that holds the library'}, 403);
    const {fingerprint, name, for: whom} = parse(c.get('doorCall'));
    const added = await devices.add({key: fingerprint as string, door: door!.key!, name: name as string, for: whom as DeviceFor})
      .catch((err: unknown) => { if (err instanceof NoDeviceNow) return err; throw err; });
    if (added instanceof NoDeviceNow) return refuse(c, added.code);
    const {id} = added;
    logEdit(c, null, 'device.add', id);
    return c.json({id, list: (await devices.state(door!.key!)).list}, 201);
  });

  const requireOwnerHere = async (c: Context<AppEnv>): Promise<Response | null> => {
    await requireInstanceOwner(c, store);
    return await seesDevices(c, store) ? null : c.json({error: 'connected computers are managed on the computer that keeps the library'}, 403);
  };

  app.get(API.devices, async (c) => {
    const refused = await requireOwnerHere(c);
    if (refused) return refused;
    return c.json((door ? {door: true, devices: door.key ? await devices.list(door.key) : []} : {door: false}) satisfies LibraryDevices);
  });

  app.delete(`${API.devices}/:id`, async (c) => {
    const refused = await requireOwnerHere(c);
    if (refused) return refused;
    const id = c.req.param('id');
    if (!door?.key) return c.json(NO_DOOR, 404);
    if (!(await devices.remove(id, door.key))) return c.json({error: 'device not found'}, 404);
    logEdit(c, null, 'device.remove', id);
    return c.body(null, 204);
  });
}
