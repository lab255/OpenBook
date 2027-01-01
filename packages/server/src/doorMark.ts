import {createHash, createHmac, timingSafeEqual} from 'node:crypto';

/**
 * How the desktop app's door for other computers proves what it passes on.
 *
 * The app gives the library a secret at each start ({@link readDoorLine}), which nothing else
 * has: it isn't the owner's, and opens nothing by itself. With it the door signs each request of
 * a connected computer, naming the key that computer proved, and the few calls it makes itself.
 */

/** How far the two clocks may be apart. They are on one computer, so this is for the way here. */
const FRESH_S = 30;
const MARK = /^v1\.([0-9a-f]{64})\.([0-9]{10})\.([0-9a-f]{64})$/;
const CALL = /^v1\.([0-9]{10})\.([0-9a-f]{64})$/;

const sign = (secret: Uint8Array, lines: string[]): string => createHmac('sha256', secret).update(lines.join('\n')).digest('hex');
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fresh = (seconds: string): boolean => Math.abs(Date.now() / 1000 - Number(seconds)) <= FRESH_S;

/** `target` is the path and query as they stand on the request line. */
export const deviceMark = (secret: Uint8Array, key: string, seconds: number, method: string, target: string): string =>
  `v1.${key}.${seconds}.${sign(secret, ['openbook-device-mark', 'v1', key, String(seconds), method, target])}`;

export const doorCall = (secret: Uint8Array, seconds: number, method: string, target: string, body: Uint8Array | string = ''): string =>
  `v1.${seconds}.${sign(secret, ['openbook-door-call', 'v1', String(seconds), method, target, createHash('sha256').update(body).digest('hex')])}`;

/** The key of the computer that a mark is for, or null if the door didn't make it for this request just now. */
export function readDeviceMark(presented: string, secret: Uint8Array, method: string, target: string): string | null {
  const [, key, seconds] = MARK.exec(presented) ?? [];
  return key && fresh(seconds) && same(presented, deviceMark(secret, key, Number(seconds), method, target)) ? key : null;
}

export function isDoorCall(presented: string, secret: Uint8Array, method: string, target: string, body: Uint8Array): boolean {
  const [, seconds] = CALL.exec(presented) ?? [];
  return !!seconds && fresh(seconds) && same(presented, doorCall(secret, Number(seconds), method, target, body));
}

/** Whether a target can only be read one way: what was signed is then also what the routes see. */
export function isPlainTarget(target: string, seen: URL): boolean {
  const [path] = target.split('?', 1);
  return target === seen.pathname + seen.search
    // eslint-disable-next-line no-control-regex
    && !/[\\#\u0000-\u0020\u007f]/.test(target)
    && !/\/\/|%2e|%2f|%5c|\/\.{1,2}(?:\/|$)/i.test(path);
}

const LINE_LIMIT = 256;
const LINE = /^OPENBOOK_DOOR (\{.*\})\r?$/;

/** The part of standard input that reading one line takes. */
export interface LineSource {
  on(event: 'data' | 'end' | 'close' | 'error', listener: (chunk?: unknown) => void): unknown;
  removeListener(event: 'data' | 'end' | 'close' | 'error', listener: (chunk?: unknown) => void): unknown;
  pause(): unknown;
}

/**
 * Reads the door's secret, the first line that the app writes to this process. Null without a
 * good one in time: the library then starts as usual, and lets no other computer in. `'gone'`
 * when the input ends first, which means that the app has. Nothing of the line is ever printed.
 * The input is left paused, for whoever watches for its end (parentDeath.ts).
 */
export function readDoorLine(input: LineSource, timeoutMs = 5000): Promise<Uint8Array | null | 'gone'> {
  return new Promise((resolve) => {
    let read = Buffer.alloc(0);
    const done = (result: Uint8Array | null | 'gone'): void => {
      clearTimeout(timer);
      input.pause();
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      input.removeListener('close', onEnd);
      input.removeListener('error', onError);
      input.on('error', () => undefined);
      resolve(result);
    };
    const onData = (chunk?: unknown): void => {
      read = Buffer.concat([read, Buffer.from(chunk as Uint8Array)]);
      const end = read.indexOf('\n');
      if (end < 0 && read.length <= LINE_LIMIT) return;
      done(end < 0 || end >= LINE_LIMIT ? null : secretIn(read.subarray(0, end).toString('utf8')));
    };
    const onEnd = (): void => done('gone');
    const onError = (): void => done(null);
    const timer = setTimeout(() => done(null), timeoutMs);
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('close', onEnd);
    input.on('error', onError);
  });
}

function secretIn(line: string): Uint8Array | null {
  try {
    const {v, secret} = JSON.parse(LINE.exec(line)?.[1] ?? 'null') as {v?: unknown; secret?: unknown};
    return v === 1 && typeof secret === 'string' && /^[0-9a-f]{64}$/.test(secret) ? new Uint8Array(Buffer.from(secret, 'hex')) : null;
  } catch {
    return null;
  }
}
