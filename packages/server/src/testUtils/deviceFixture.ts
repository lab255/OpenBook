import type {Hono} from 'hono';
import {DEVICE_MARK_HEADER, DOOR_CALL_HEADER} from '@book.dev/sdk';
import type {createApp} from '../app';
import type {DeviceFor} from '../devices';
import {deviceMark, doorCall} from '../doorMark';
import type {PageStore} from '../store';
import {ISS} from './accessFixture';

/** A fingerprint that stands for a key. */
export const keyOf = (n: number): string => n.toString(16).padStart(64, '0');
export const DOOR = 'd'.repeat(64);
export const DOOR_SECRET = Uint8Array.from({length: 32}, (_, i) => i);
type App = Pick<ReturnType<typeof createApp>, 'request'> | Hono;
export type Ask = (path: string, init?: RequestInit) => Promise<Response>;

const now = (): number => Math.floor(Date.now() / 1000);
/** What the listener that the app uses says about a request. */
export const throughDoor = (target: string, door: 'socket' | 'port' = 'socket') => ({door, incoming: {url: target}});

const sent = (app: App, sign: (method: string, target: string, body: string) => Record<string, string>): Ask => async (target, init = {}) => app.request(
  target, {...init, headers: {'X-OpenBook-Client': '1', 'Content-Type': 'application/json', ...sign(init.method ?? 'GET', target, String(init.body ?? '')), ...init.headers as Record<string, string>}}, throughDoor(target),
);
/** Requests of the computer with this key, as the door passes them on. */
export const asDevice = (app: App, key: string, secret = DOOR_SECRET): Ask =>
  sent(app, (method, target) => ({[DEVICE_MARK_HEADER]: deviceMark(secret, key, now(), method, target)}));
/** What the door asks for itself. */
export const asDoor = (app: App, secret = DOOR_SECRET): Ask =>
  sent(app, (method, target, body) => ({[DOOR_CALL_HEADER]: doorCall(secret, now(), method, target, body)}));
export const startDoor = (app: App, door = DOOR, list: string | null = null): Promise<Response> =>
  asDoor(app)('/api/door/start', {method: 'POST', body: JSON.stringify({door, list})});

/** Who uses each device, and who may do the same when signed in. */
export const deviceClasses = {
  'device-me': 'owner', 'device-admin': 'admin', 'device-reader': 'reader', 'device-writer': 'writer', 'device-new': 'stranger',
} as const;
export type DeviceClass = keyof typeof deviceClasses;

/** Opens the door and lets one device of each kind in. The people need access first. */
export async function letDevicesIn(store: PageStore, app: App): Promise<Record<DeviceClass, {id: string; key: string; request: Ask}>> {
  await startDoor(app);
  await store.devices.setOwnerHere(`${ISS}#owner`);
  const all: Partial<Record<DeviceClass, {id: string; key: string; request: Ask}>> = {};
  for (const [n, [who, person]] of Object.entries(deviceClasses).entries()) {
    const key = keyOf(n + 1);
    const whom: DeviceFor = who === 'device-me' ? {me: true} : who === 'device-new' ? {new: 'Ann'} : {person: `${ISS}#${person}`};
    const {id} = await store.devices.add({key, door: DOOR, name: `${person}'s computer`, for: whom});
    all[who as DeviceClass] = {id, key, request: asDevice(app, key)};
  }
  return all as Required<typeof all>;
}
