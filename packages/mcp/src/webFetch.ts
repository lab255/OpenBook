/**
 * Fetching a web address on someone else's say-so.
 *
 * `save_web_page` makes the process that runs the connector (the desktop app's
 * server, or the stdio connector) request an address an agent chose. That must
 * never become a way to reach what only this machine can reach, so:
 *
 *  - only http and https, on their usual ports, without a name or password;
 *  - the host name is resolved HERE, every address it has must be public, and the
 *    connection goes to exactly the address that was checked. The name is not
 *    looked up again, so it can't point elsewhere a moment later (DNS rebinding);
 *  - a redirect is a new address and passes through all of this again;
 *  - size (also after unpacking), time, number of redirects and content type are
 *    limited;
 *  - no cookies, credentials or referrer are ever sent, and nothing the client
 *    says can add a header.
 *
 * Runs under Node and under Bun (the packaged app). Bun reports a request that was
 * destroyed as a normal end, so every limit rejects by itself first.
 */
import {lookup} from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import {isIP} from 'node:net';
import {networkInterfaces} from 'node:os';
import {brotliDecompressSync, gunzipSync, inflateSync} from 'node:zlib';

const MAX_REDIRECTS = 5;
const USER_AGENT = 'Mozilla/5.0 (compatible; OpenBook)';

/** A refusal or failure, worded for the person who asked. */
export class WebFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebFetchError';
  }
}

// ── Which addresses are public ───────────────────────────────────────────────

const v4 = (address: string): number => address.split('.').reduce((n, part) => n * 256 + Number(part), 0);

/** IPv4 ranges that are not the public internet (IANA special-purpose registry). */
const CLOSED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // this network
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier NAT, also some cloud metadata
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments, also some cloud metadata
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
  ['168.63.129.16', 32], // Azure's host service, on a public-looking address
];

const isPublicV4 = (address: string): boolean => {
  const n = v4(address);
  return !CLOSED_V4.some(([base, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4(base) / 2 ** (32 - bits)));
};

/** The eight groups of a valid IPv6 address. */
function v6Groups(address: string): number[] {
  const plain = address.split('%')[0].replace(/(\d+\.\d+\.\d+\.\d+)$/, (dotted) => {
    const n = v4(dotted);
    return `${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
  });
  const [head, tail] = plain.split('::');
  const groups = (part: string | undefined): number[] => (part ? part.split(':').map((group) => parseInt(group, 16)) : []);
  const before = groups(head);
  const after = groups(tail);
  return tail === undefined ? before : [...before, ...Array<number>(8 - before.length - after.length).fill(0), ...after];
}

const isPublicV6 = (address: string): boolean => {
  const g = v6Groups(address);
  // NAT64 (64:ff9b::/96) is how an IPv6-only network reaches an IPv4 address.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((group) => group === 0)) {
    return isPublicV4([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.'));
  }
  // Only 2000::/3 is public at all. That leaves out loopback, link-local, private,
  // multicast, and IPv4 addresses written as IPv6.
  if (g[0] < 0x2000 || g[0] > 0x3fff) return false;
  if (g[0] === 0x2001 && g[1] < 0x200) return false; // 2001::/23: Teredo and other protocols
  if (g[0] === 0x2001 && g[1] === 0xdb8) return false; // documentation
  if (g[0] === 0x2002) return false; // 6to4 carries an IPv4 address
  if (g[0] === 0x3fff && g[1] < 0x1000) return false; // documentation
  return true;
};

/** Whether two IPv6 addresses may belong to one home or office. It is given 48 bits or more, and may use them for several networks. */
export const isSameSite = (a: string, b: string): boolean => v6Groups(a).slice(0, 3).join(':') === v6Groups(b).slice(0, 3).join(':');

/** This machine's own addresses, and its neighbours on IPv6. */
function isOwnNetwork(address: string): boolean {
  const own = Object.values(networkInterfaces()).flatMap((list) => list ?? []).map((entry) => entry.address);
  if (isIP(address) === 4) return own.includes(address);
  return own.some((mine) => isIP(mine.split('%')[0]) === 6 && isSameSite(mine, address));
}

/** Whether an IP address is on the public internet, as opposed to this machine or its network. */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 0) return false;
  return (kind === 4 ? isPublicV4(address) : isPublicV6(address)) && !isOwnNetwork(address);
}

// ── One request ──────────────────────────────────────────────────────────────

export interface WebFetchOptions {
  /** What the server is asked for, and the media types accepted back (a prefix ends in `/`). */
  accept: string;
  types: readonly string[];
  /** Largest body, before and after unpacking. */
  maxBytes: number;
  /** For everything: lookup, redirects and the whole download. */
  timeoutMs: number;
  signal?: AbortSignal;
  /** Told each address, also after a redirect, before its name is looked up. Nothing is requested when this throws. */
  before?: (address: string, redirected: boolean) => Promise<void>;
  /** Asked once more right before each request, because looking up a name can take long. Nothing more is requested when this throws. */
  goOn?: () => Promise<void>;
}

export interface WebResponse {
  /** The address that finally answered, after redirects. */
  url: string;
  mime: string;
  charset?: string;
  bytes: Uint8Array;
}

/** What tests replace. The checks themselves can't be replaced or turned off. */
export interface WebFetchNetwork {
  resolve?: (hostname: string) => Promise<string[]>;
  /** Where to really connect for an address that passed the checks. */
  dial?: (address: string, port: number) => {host: string; port: number; ca?: string};
}

export type WebFetch = (url: string, options: WebFetchOptions) => Promise<WebResponse>;

/** Longer than addresses of articles are. What an agent asks for reaches the site, and could carry anything. */
const MAX_ASKED = 2_000;

/** Parse the address someone asks for, and refuse one that is too long. */
export function parseAskedAddress(raw: string): URL {
  const url = parseWebAddress(raw);
  if (raw.length > MAX_ASKED || url.href.length > MAX_ASKED) throw new WebFetchError(`The address is longer than ${MAX_ASKED} characters.`);
  return url;
}

/** Parse an address and refuse what can't be a public web page. */
export function parseWebAddress(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new WebFetchError('That is not a web address. Pass a full one, such as https://example.com/article.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new WebFetchError('Only http and https addresses can be saved.');
  if (url.username || url.password) throw new WebFetchError('The address contains a name or password. Pass it without them.');
  if (url.port) throw new WebFetchError('Only addresses on the usual web ports can be saved.');
  return url;
}

/** `asked` is the site someone asked for. After a redirect only that one is named: where it led is the site's to choose, and so are the words in it. */
async function publicAddresses(url: URL, asked: string, resolve: NonNullable<WebFetchNetwork['resolve']>): Promise<string[]> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await resolve(host);
  } catch {
    addresses = [];
  }
  // One private address among public ones is enough to refuse: that mix is an attack or a
  // mistake. Both cases read the same, so this can't be used to find names on a private network.
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) {
    throw new WebFetchError(`${url.hostname === asked ? host : `What ${asked} redirects to`} is not a public web site: it doesn't exist, or it is on this computer or a private network.`);
  }
  return addresses;
}

const resolveAll = async (hostname: string): Promise<string[]> => (await lookup(hostname, {all: true})).map(({address}) => address);

const UNPACK: Record<string, (packed: Uint8Array, options: {maxOutputLength: number}) => Uint8Array> = {
  gzip: gunzipSync, 'x-gzip': gunzipSync, br: brotliDecompressSync, deflate: inflateSync,
};

const size = (bytes: number): string => `${Math.round(bytes / 1024 / 1024)} MB`;

/** Connection trouble with one address; another address of the same site may work. */
class ConnectError extends Error {}

type Answer = {redirect: string} | {response: WebResponse};

function requestOnce(url: URL, asked: string, address: string, options: WebFetchOptions, network: WebFetchNetwork, signal: AbortSignal): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const target = network.dial?.(address, secure ? 443 : 80) ?? {host: address, port: secure ? 443 : 80};
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const request = (secure ? https : http).request({
      ...target,
      // The certificate must be the site's, though we connect to a number.
      ...(secure && !isIP(hostname) ? {servername: hostname} : {}),
      method: 'GET',
      path: `${url.pathname}${url.search}`,
      agent: false,
      headers: {Host: url.host, 'User-Agent': USER_AGENT, Accept: options.accept, 'Accept-Encoding': 'gzip, br', Connection: 'close'},
    });
    const stop = (error: Error): void => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
      request.destroy();
    };
    const onAbort = (): void => stop(new WebFetchError(options.signal?.aborted ? 'Stopped.' : `${asked} took too long to answer.`));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, {once: true});
    request.on('error', (error) => stop(new ConnectError(error.message)));
    request.on('response', (answer) => {
      const header = (name: string): string => {
        const value = answer.headers[name];
        return (Array.isArray(value) ? value[0] : value) ?? '';
      };
      const done = (result: Answer): void => {
        signal.removeEventListener('abort', onAbort);
        resolve(result);
        request.destroy();
      };
      const status = answer.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        if (!header('location')) return stop(new WebFetchError(`${asked} redirects without saying where to.`));
        return done({redirect: header('location')});
      }
      if (status !== 200) return stop(new WebFetchError(`${asked} answered with status ${status}.`));
      const [mime = '', ...parameters] = header('content-type').split(';').map((part) => part.trim());
      const type = mime.toLowerCase();
      if (!options.types.some((allowed) => (allowed.endsWith('/') ? type.startsWith(allowed) : type === allowed))) {
        // The site chooses these words too, so they are repeated only when they are a type.
        const sent = !type ? 'something without a type' : type.length <= 60 && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(type) ? `"${type}"` : 'something else';
        return stop(new WebFetchError(`${asked} sent ${sent}, which can't be saved.`));
      }
      const encoding = header('content-encoding').trim().toLowerCase();
      const unpack = UNPACK[encoding];
      if (encoding && encoding !== 'identity' && !unpack) return stop(new WebFetchError(`${asked} sent a form of compression that can't be read.`));
      const tooLarge = (): void => stop(new WebFetchError(`It is larger than ${size(options.maxBytes)}.`));
      const announced = Number(header('content-length') || NaN);
      if (announced > options.maxBytes) return tooLarge();

      const chunks: Buffer[] = [];
      let received = 0;
      answer.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > options.maxBytes) return tooLarge();
        chunks.push(chunk);
      });
      answer.on('error', () => stop(new WebFetchError(`${asked} stopped before everything arrived.`)));
      answer.on('end', () => {
        if (received < announced) return stop(new WebFetchError(`${asked} stopped before everything arrived.`));
        let bytes: Uint8Array = Buffer.concat(chunks);
        if (unpack && bytes.length > 0) {
          try {
            bytes = unpack(bytes, {maxOutputLength: options.maxBytes});
          } catch (error) {
            return (error as {code?: string}).code === 'ERR_BUFFER_TOO_LARGE' ? tooLarge() : stop(new WebFetchError(`${asked} sent damaged data.`));
          }
        }
        const charset = parameters.map((parameter) => /^charset="?([\w.:-]+)"?$/i.exec(parameter)?.[1]).find(Boolean);
        done({response: {url: url.href, mime: type, ...(charset ? {charset} : {}), bytes}});
      });
    });
    request.end();
  });
}

/** Wait for something that can't be cancelled itself, but no longer than the signal. */
const orAborted = <T>(work: Promise<T>, signal: AbortSignal, message: string): Promise<T> => new Promise((resolve, reject) => {
  const onAbort = (): void => reject(new WebFetchError(message));
  if (signal.aborted) return onAbort();
  signal.addEventListener('abort', onAbort, {once: true});
  work.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
});

/** Build the guarded fetch. `network` is for tests only. */
export function createWebFetch(network: WebFetchNetwork = {}): WebFetch {
  return async (raw, options) => {
    const signal = AbortSignal.any([AbortSignal.timeout(options.timeoutMs), ...(options.signal ? [options.signal] : [])]);
    let url = parseWebAddress(raw);
    const asked = url.hostname;
    const tooLong = `${asked} took too long to answer.`;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (options.before) await orAborted(options.before(url.href, hop > 0), signal, tooLong);
      const addresses = await orAborted(publicAddresses(url, asked, network.resolve ?? resolveAll), signal, tooLong);
      let answer: Answer | undefined;
      for (const address of addresses.slice(0, 3)) {
        if (options.goOn) await orAborted(options.goOn(), signal, tooLong);
        try {
          answer = await requestOnce(url, asked, address, options, network, signal);
          break;
        } catch (error) {
          if (!(error instanceof ConnectError)) throw error;
        }
      }
      if (!answer) throw new WebFetchError(`Could not connect to ${asked} securely, or at all.`);
      if ('response' in answer) return answer.response;
      let next: URL;
      try {
        next = new URL(answer.redirect, url);
      } catch {
        throw new WebFetchError(`${asked} redirects to something that is not an address.`);
      }
      if (url.protocol === 'https:' && next.protocol === 'http:') throw new WebFetchError(`${asked} redirects from a secure to an insecure address.`);
      next.hash ||= url.hash;
      url = parseWebAddress(next.href);
    }
    throw new WebFetchError(`${asked} redirects too many times.`);
  };
}
