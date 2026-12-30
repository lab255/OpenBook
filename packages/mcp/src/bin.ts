#!/usr/bin/env node
import {createHash, createHmac, randomBytes, timingSafeEqual} from 'node:crypto';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {AGENT_TOKEN_REACH_HEADER, API, CLIENT_HEADER, HttpDataClient, LOCAL_CREATE_HEADER, NETWORK_VIEW_CODE, type FetchLike} from '@book.dev/sdk';
import {createOpenBookMcpServer} from './server';

/**
 * Stdio entry point. Point `OPENBOOK_URL` at a running OpenBook server (the
 * desktop app's embedded server, `pnpm dev`, or a headless deployment) and
 * register this binary with an MCP client. stdout belongs to the protocol —
 * all human-facing output goes to stderr.
 *
 * `OPENBOOK_TOKEN` is the agent token to use (Settings → Agents & AI admin). It is read
 * from the environment only, never from an argument, and is never printed. It is sent
 * only to a server that has just shown it is the library that issued it: see
 * {@link confirmServer}.
 *
 * The write tools honor the library's AGENT-EDITS POLICY, resolved PER WRITE from
 * the target page's `agentEdits` override and the instance-wide mode (AGED-3):
 * only a resolved `direct` applies a change immediately, otherwise it persists a
 * REVIEWABLE SUGGESTION. The safe default is `suggest`. This is governed entirely
 * by the library's Settings → Agents toggle (and per-page overrides) — NOT by any
 * environment variable or tool argument the client controls, so a client can never
 * opt itself out of review. The legacy `OPENBOOK_MCP_ALLOW_DIRECT_EDITS` env grant
 * is RETIRED (it no longer enables direct edits).
 */
const url = process.env.OPENBOOK_URL ?? 'http://127.0.0.1:4319';
const baseUrl = url.replace(/\/+$/, '');
const token = (process.env.OPENBOOK_TOKEN ?? '').trim() || undefined;

/**
 * Sanitize a server-reported string before echoing it into a terminal error.
 * Drops control characters (which includes the ESC that introduces ANSI/CSI
 * escape sequences, so a hostile responder can't inject escape codes into the
 * operator's terminal) and clamps the length so it can't flood stderr.
 */
function sanitizeServerString(value: string, max = 64): string {
  // Char-code filtering avoids embedding raw control chars in a regex literal.
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    // Strip C0 controls + DEL and the C1 range (0x00–0x1f, 0x7f–0x9f).
    const isControl = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    if (!isControl) out += ch;
  }
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

// AGED-3: `OPENBOOK_MCP_ALLOW_DIRECT_EDITS` is RETIRED as a grant — direct edits are
// decided per write by the library's agent-edits policy (Settings → Agents + per-page
// overrides), never by this process's environment. If it's still set we warn ONCE so
// an operator relying on it learns where the control moved; it changes NO behaviour.
const legacyDirectEnvSet = process.env.OPENBOOK_MCP_ALLOW_DIRECT_EDITS !== undefined;

/**
 * The library this connector was configured for (STAB-5). When set, the endpoint's
 * advertised `instanceId` MUST match it before we adopt the connection — this is
 * what stops the connector from silently adopting a FOREIGN responder that happens
 * to answer on the same loopback port (e.g. a stale `pnpm dev` with its own data
 * dir), which would report the app's real pages as "nonexistent". The desktop app
 * emits this alongside `OPENBOOK_URL` in the connector config it shows in Settings.
 * Unset ⇒ identity can't be verified (a reachability-only probe, as before) — set
 * it whenever you know the target library.
 */
const expectedInstanceId = (process.env.OPENBOOK_INSTANCE_ID ?? '').trim() || undefined;

const CHECK_TIMEOUT_MS = 10_000;

/** A server answered, but not with something this connector can go ahead on. */
class ConnectorError extends Error {}

/** A server's own explanation, safe to print: no control characters, no token, short. */
async function serverMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as {error?: unknown} | null;
  const text = sanitizeServerString(typeof body?.error === 'string' ? body.error : '', Infinity);
  return sanitizeServerString(token ? text.replaceAll(token, '[token]') : text, 400) || `HTTP ${res.status}`;
}

/**
 * `fetch`, with a failure to connect explained. Without this a tool call made while the app
 * is closed says only "fetch failed". A cancelled call keeps its own error.
 */
const reach: FetchLike = async (input, init) => {
  try {
    return await fetch(input, init);
  } catch (err) {
    if (init?.signal?.aborted && (init.signal.reason as {name?: unknown} | undefined)?.name !== 'TimeoutError') throw err;
    const cause = (err as {cause?: {message?: unknown}}).cause?.message;
    if (init?.redirect === 'error' && typeof cause === 'string' && cause.includes('redirect')) {
      throw new ConnectorError(`the server at ${url} redirects to another address. ${token ? 'The token was not sent there. ' : ''}Check OPENBOOK_URL.`);
    }
    throw new ConnectorError(
      `OpenBook can't be reached at ${url}. Open the app. If it is open, check that the agent API is on ` +
        '(Settings → Agents & AI admin), that OPENBOOK_URL is right, and that no other program uses that port.',
    );
  }
};

/** A request that carries no token. When there is one, a redirect can't choose who gets it. */
function ask(path: string): Promise<Response> {
  return reach(`${baseUrl}${path}`, {redirect: token ? 'error' : 'follow', cache: 'no-store', signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)});
}

/** The library id the server reports without a token, checked against the expected one. */
async function confirmInstanceId(): Promise<void> {
  const res = await ask(API.instance);
  if (!res.ok) throw new ConnectorError(`${url} refused the connection: ${await serverMessage(res)}`);
  const {instanceId} = ((await res.json().catch(() => null)) ?? {}) as {instanceId?: unknown};
  if (!expectedInstanceId || instanceId === expectedInstanceId) return;
  // The reported id comes from an UNTRUSTED responder — sanitize before echoing to
  // a terminal so a hostile server can't inject ANSI escapes or flood stderr.
  const reported =
    typeof instanceId === 'string'
      ? sanitizeServerString(instanceId)
      : '(no instance id — not an OpenBook STAB-5 server)';
  throw new ConnectorError(
    `endpoint identity mismatch at ${url} — expected library ${expectedInstanceId} ` +
      `but the server there reports ${reported}. ` +
      'A different process is answering on that port; refusing to adopt it. ' +
      'Point OPENBOOK_URL at the intended library\'s server, or free the port.',
  );
}

/**
 * Establish that the token may be sent to whatever is answering at `url`, without sending it.
 *
 * The server proves it holds the token's hash by answering a random nonce. The two values
 * match `agentTokenProofId` / `agentTokenProof` in `packages/server/src/agentTokens.ts`.
 *
 * This stops a program that only took the port. It does not stop one that can also reach
 * the library, which could pass the question on and the answer back.
 */
async function confirmServer(secret: string): Promise<void> {
  const hash = createHash('sha256').update(secret, 'utf8').digest('hex');
  const id = createHash('sha256').update(`openbook-agent-proof-id:${hash}`).digest('hex');
  const nonce = randomBytes(32).toString('hex');
  const res = await ask(`/api/agent-proof?id=${id}&nonce=${nonce}`);
  if (res.ok) {
    const {proof} = ((await res.json().catch(() => null)) ?? {}) as {proof?: unknown};
    const expected = createHmac('sha256', hash).update(`openbook-agent-proof:${nonce}`).digest();
    const given = Buffer.from(typeof proof === 'string' ? proof : '', 'hex');
    if (given.length === expected.length && timingSafeEqual(given, expected)) return;
    throw new ConnectorError(
      `the program answering at ${url} is not the library that issued this token. The token was not sent. ` +
        'Check OPENBOOK_URL, or free the port.',
    );
  }
  const {code} = ((await res.clone().json().catch(() => null)) ?? {}) as {code?: unknown};
  if (code === 'agent-token-unknown') {
    throw new ConnectorError(
      `the library at ${url} does not recognise this token. The token was not sent. It may have been revoked or ` +
        'have expired, or the agent API may be off. In OpenBook, open Settings → Agents & AI admin, create a ' +
        'token, and set it as OPENBOOK_TOKEN.',
    );
  }
  if (code === NETWORK_VIEW_CODE) {
    throw new ConnectorError(`the server at ${url} takes no tokens at this address: ${await serverMessage(res)} The token was not sent.`);
  }
  // Only a plain 404 means that the server has no such route. Anything else is a passing
  // fault or a refusal, and says nothing about the token or the server's version.
  if (res.status !== 404 || code !== undefined) {
    throw new ConnectorError(`the server at ${url} couldn't check the token: ${await serverMessage(res)}. The token was not sent. Try again.`);
  }
  throw new ConnectorError(
    `the server at ${url} can't show that it issued this token. The token was not sent. A token needs OpenBook 4.6.3 ` +
      'or later: update OpenBook. If it is up to date, check that no other program uses that port.',
  );
}

/**
 * Confirm the server before EVERY request that carries the token, not only at startup: this
 * process outlives the app, and another program can take the port once the app has quit.
 */
function tokenFetch(secret: string): FetchLike {
  return async (input, init = {}) => {
    await confirmServer(secret);
    const headers = {...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${secret}`};
    return reach(input, {...init, headers, redirect: 'error'});
  };
}

const NEEDS_TOKEN = 'Without a token, web pages can only be saved to a library on this computer that lets guests add pages, and it did not confirm that. Nothing was requested. '
  + 'Create a token without internet access in OpenBook (Settings → Agents & AI admin) and set it as OPENBOOK_TOKEN.';

/**
 * The address of a web page can carry text to the site, so nothing may be requested for an
 * agent that can only read, or for one that reaches the library over the internet: the owner
 * can allow that for a token, but only where the library itself requests and logs it. The
 * library is asked with a write that no route takes: refused where writing isn't allowed,
 * and otherwise not found. It says that it comes from OpenBook, as every write must that has
 * no token. A header of the answer says what the token is for. Without a token, another
 * one says that this caller may create pages and didn't come over the internet, and the
 * library must be on this computer. Anything else counts as no.
 */
async function refuseWebPage(send: FetchLike): Promise<string | null> {
  if (!token && !/^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(new URL(baseUrl).hostname)) return NEEDS_TOKEN;
  const {status, headers} = await send(`${baseUrl}/api/comments`, {method: 'POST', headers: {[CLIENT_HEADER]: '1'}, redirect: 'error'});
  if (status !== 404) return 'Saving a web page needs write access, and the library did not confirm it. Nothing was requested.';
  if (!token) return headers.get(LOCAL_CREATE_HEADER) === '1' ? null : NEEDS_TOKEN;
  const madeFor = headers.get(AGENT_TOKEN_REACH_HEADER);
  if (madeFor === 'local') return null;
  return madeFor === 'remote'
    ? 'This connector does not save web pages with a token that also works over the internet, and this is one. Nothing was requested. Create a token without internet access in OpenBook (Settings → Agents & AI admin) and set it as OPENBOOK_TOKEN. Or connect the app to the library\'s own MCP address, /api/mcp, and turn on Save web pages for it there.'
    : 'Saving a web page needs a token without internet access, and the library did not say whether this one has it. Nothing was requested. Update OpenBook. If it is up to date, something between here and the library, such as a proxy, removes the header ' + AGENT_TOKEN_REACH_HEADER + ' from its answers: connect to the library directly.';
}

async function main(): Promise<void> {
  if (token && !/^obat_[\w-]+$/.test(token)) {
    console.error('openbook-mcp: OPENBOOK_TOKEN is not an OpenBook agent token (they start with "obat_").');
    process.exit(1);
  }
  const send = token ? tokenFetch(token) : reach;
  const client = new HttpDataClient(url, undefined, {fetchImpl: send});
  // Verify we reached the RIGHT server (reachability + identity) before adopting it.
  try {
    await (token ? confirmServer(token) : confirmInstanceId());
  } catch (err) {
    console.error(`openbook-mcp: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  if (legacyDirectEnvSet) {
    console.error(
      'openbook-mcp: OPENBOOK_MCP_ALLOW_DIRECT_EDITS is set but no longer grants direct edits (AGED-3). ' +
        'Direct-vs-suggest is now decided per write by the library\'s agent-edits policy — set it in ' +
        'Settings → Agents (and override per page). Remove this variable.',
    );
  }
  const server = createOpenBookMcpServer(client, {refuseWebPage: () => refuseWebPage(send)});
  await server.connect(new StdioServerTransport());
  console.error(
    `openbook-mcp: serving library at ${url} over stdio ` +
      '(writes honor the library/page agent-edits policy — reviewable suggestion by default)',
  );
}

main().catch((err: unknown) => {
  console.error('openbook-mcp: fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
