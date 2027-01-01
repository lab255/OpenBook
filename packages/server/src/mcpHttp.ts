/**
 * Remote streamable-HTTP MCP transport (AGENT-5).
 *
 * Exposes OpenBook's OWN MCP server (`@book.dev/mcp`) to external agents over
 * `ALL /api/mcp`, so a loopback/LAN MCP client (Claude Desktop, Cursor, …) can
 * drive a library through the same tool contract the stdio server uses. This is
 * the outward, owner-gated surface — DARK by default and structurally loopback/
 * LAN-only. It carries NO authorization of its own; every guarantee is inherited
 * from the request pipeline the mount sits behind and from the loop-back below.
 *
 * ── The load-bearing security invariant: a PAT-looped HttpDataClient ─────────────
 * The handler is given ONE data client and one only: an {@link HttpDataClient} with
 * an empty base URL and an injected `fetchImpl` that re-enters THIS app via
 * `app.request(...)`, attaching from scratch ONLY:
 *   - `Authorization: Bearer <the same PAT>` the caller presented, and
 *   - the preserved `FORWARDED_HEADER` if the inbound request carried one.
 * It NEVER attaches `LOCAL_OWNER_HEADER`, an identity JWS, or any other header, and
 * it NEVER spreads the inbound MCP request's headers. The handler NEVER touches the
 * `store` or a `LocalDataClient` — those would bypass `authorize()`.
 *
 * Consequence: every MCP tool call becomes an inner HTTP request carrying the same
 * PAT, so the WHOLE request pipeline (bearer gate, forwarded-reject, PAT resolution,
 * guest floor, and the AGENT-6 scope-gate) re-fires per tool call. Scope is enforced
 * FOR FREE by the loop-back — a read PAT's write tool hits an inner 403 (the tool
 * errors); a write PAT's edits post as reviewable SUGGESTIONS (`allowDirectEdits:
 * false`), never applied. An MCP-layer bug therefore cannot out-privilege the PAT's
 * own REST access.
 *
 * ── Reach ───────────────────────────────────────────────────────────────────────
 * Loopback/LAN only. A forwarded request never resolves a PAT (AGENT-6 refuses a
 * `Bearer obat_` carrying `FORWARDED_HEADER` at principal resolution, 403), so it
 * never reaches this handler with an `agentToken` set; the belt-and-braces check
 * below is a second line if the mount order ever changes. Exposure over
 * `*.book.cloud` (the edge) is deliberately OUT OF SCOPE (deferred, owner-gated
 * separately).
 */

import type {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {WebStandardStreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {createOpenBookMcpServer, type OpenBookMcpOptions} from '@book.dev/mcp';
import {API, HttpDataClient, WEB_PAGE_LIMITS, type FetchLike} from '@book.dev/sdk';
import {fromElsewhere} from './elsewhere';
import {throughWebAddress, WITHIN_WEB_REQUEST} from './webAddress';
import {requireAccess} from './access';
import type {AppEnv} from './appEnv';
import type {PageStore} from './store';
import {bearerAgentToken, isAgentApiEnabled, isAgentRemoteEnabled, remoteMcpAdmitted} from './agentTokens';

/**
 * Max inbound body for a JSON-RPC tool call (DoS parity with the asset/relay/awareness
 * routes, which each carry their own `bodyLimit`). This is the outward, PAT-authenticated
 * surface, so cap the body an authenticated caller can push. 1 MiB is generous for MCP
 * tool arguments (matching the `/updates` relay cap) — oversized → 413.
 */
const MCP_MAX_BODY_BYTES = 1024 * 1024; // 1 MiB per JSON-RPC POST

const WEB_PAGES_OFF = 'Saving web pages is off for this app. The owner of the library can turn it on in OpenBook (Settings → Agents & AI admin → Save web pages).';

/**
 * Mount the remote MCP transport at `ALL /api/mcp`. Wired in `createApp` beside the
 * AI routes; the `/api/*` middleware stack (bearer gate, forwarded-reject, PAT
 * resolution + guest floor, scope-gate) is registered above and has already run by
 * the time this handler executes. The `app` reference is captured for the loop-back
 * `fetchImpl`. A `bodyLimit` middleware fronts the handler for DoS parity.
 */
export function mountMcpHttp(app: Hono<AppEnv>, store: PageStore): void {
  app.all(
    API.mcp,
    bodyLimit({maxSize: MCP_MAX_BODY_BYTES, onError: (c) => c.json({error: 'request body too large'}, 413)}),
    async (c) => {
    // 1. Require a PAT — NEVER guest / jws / loopback-owner. `agentToken` is set only by
    //    AGENT-6's principal mw after a valid `Bearer obat_` resolved. When it is absent,
    //    stay DARK: hide the endpoint's existence while the feature is disabled (404), and
    //    otherwise report that a PAT is required (401). This is the ONLY place the agentApi
    //    gate is read — once `agentToken` is set the principal mw has already confirmed the
    //    feature is live (and 401'd the PAT otherwise), so the authenticated path needs no
    //    re-read. (`isAgentApiEnabled` is false when `OPENBOOK_AGENT_API=0` OR the setting
    //    is off, the default.)
      const agentToken = c.get('agentToken');
      const pat = bearerAgentToken(c);
      if (!agentToken || !pat) {
        return (await isAgentApiEnabled(store))
          ? c.json({error: 'unauthorized'}, 401)
          : c.json({error: 'not found'}, 404);
      }

      // 2. Belt-and-braces forwarded guard (AGENT-7, shared with the principal mw via
      //    `remoteMcpAdmitted` so the two can never drift). A forwarded request reaches
      //    here ONLY when the principal mw already admitted it (path `/api/mcp` +
      //    remote-enabled + a `remote_ok` token); re-assert the SAME conjunction as a
      //    second line if the mount order ever changes. A forwarded request that fails
      //    the conjunction (or a marker present with remote OFF / a non-remote token)
      //    403s exactly as the loopback/LAN-only feature did before AGENT-7.
      if (fromElsewhere(c) && !(await remoteMcpAdmitted(c, store, agentToken.remote))) {
        return c.json({error: 'the MCP endpoint is not accessible over a forwarded connection'}, 403);
      }

      // 3. The loop-back fetch: re-enter THIS app carrying ONLY the same PAT. Headers are
      //    built from scratch on top of the SDK client's own request headers (its
      //    Content-Type for a JSON body) — the inbound MCP request's headers are NEVER
      //    spread in, and no LOCAL_OWNER_HEADER / identity JWS is ever attached. The
      //    inbound FORWARDED marker is deliberately DROPPED (AGENT-7 §3.4.6): the inner
      //    `app.request` calls are trusted in-process function calls, not a network hop,
      //    and keeping the marker would make every inner non-`/api/mcp` tool call (e.g.
      //    `GET /api/pages`) hit the conjunctive forwarded-guard on a non-MCP path and
      //    403, bricking every tool. Dropped, each inner call resolves as a plain LOCAL
      //    PAT: dark gate → hash lookup → per-token limiter → scope-gate → per-page
      //    authorize() — identical to a LAN MCP call, inheriting every local confinement
      //    and NEVER the local-owner hatch (no LOCAL_OWNER_HEADER, never claimable by a
      //    PAT-bearing request). This is the whole security model.
      //    What stays is that the call is part of a request from the web: once the library
      //    is taken off the web, the calls still to come are refused (webAddress.ts).
      const within = throughWebAddress(c) ? WITHIN_WEB_REQUEST : undefined;
      const fetchImpl: FetchLike = async (input, init = {}) => {
        const headers: Record<string, string> = {
          ...(init.headers as Record<string, string> | undefined),
          Authorization: `Bearer ${pat}`,
        };
        // `keepalive` is for a browser whose page may go away. Here, Node refuses it as soon as
        // a route measures the body on the way in (`bodyLimit`), as the one for uploads does.
        return app.request(input, {...init, headers, keepalive: false}, within);
      };

      // The ONLY client the MCP server may hold: the PAT-looped HttpDataClient. Never the
      // `store`, never a LocalDataClient (either would bypass authorize()). Empty base URL
      // + injected fetchImpl = every call routes back through the app's own middleware.
      const client = new HttpDataClient('', undefined, {fetchImpl});
      // AGED-2 → AGED-3 → AGED-6 seam. The old static `allowDirectEdits: false` is GONE:
      // the agent-edits mode resolves PER PAGE (a page override can differ from the
      // instance mode), so direct-vs-suggest MUST be decided per write, not once at mount.
      // AGED-3 reshaped `createOpenBookMcpServer` to take a POLICY CLIENT — a `DataClient`
      // that also exposes the per-page agent-edits accessor — and each write tool resolves
      // the mode per call. AGED-6: the client reads `getEffectiveAgentEdits(pageId)` — the
      // SERVER-RESOLVED effective mode on `GET /api/pages/:id/agent-edits` (`.effective`) —
      // so an `inherit` page's instance default resolves WITHOUT the privileged
      // `GET /api/instance` read (which the AGENT-6 scope-gate denies to a PAT). The
      // PAT-looped `HttpDataClient` ALREADY IS that policy client: its accessor routes
      // through this same loop-back `fetchImpl`, so the PAT's own read access governs it.
      // And independently, the app.ts server write gate is the authoritative teeth on the
      // inner direct write — a suggest-mode direct edit 403s at the REST layer no matter
      // what the tool attempts, so an MCP-layer bug can never out-privilege the PAT.
      //
      // `save_web_page` is the one tool that reaches beyond the library: THIS process
      // requests the address, and what is in the address reaches the site. So the checks come
      // before the request, not only when the result is stored, and each address is logged.
      // They read the stored token each time: turning something off works on a running save too.
      const webPageStopped = async (): Promise<string | null> => {
        if (within) {
          const {webAddressOff, webAddressSignIn} = await store.getInstanceConfig();
          if (webAddressOff) return 'This library is not on the web at the moment.';
          if (webAddressSignIn) return 'Everyone signs in at the web address of this library, so agents can’t use it.';
        }
        const token = await store.getStreamAgentToken(agentToken.id);
        if (!token || !(await isAgentApiEnabled(store))) return 'This agent no longer has access to the library.';
        if (token.scope !== 'write') return 'This agent may only read. Saving a web page needs write access.';
        if (!token.remote) return null;
        if (!(await isAgentRemoteEnabled(store))) return 'This library is not open to agents over the internet.';
        return token.webPages ? null : WEB_PAGES_OFF;
      };
      const refuseWebPage: OpenBookMcpOptions['refuseWebPage'] = async ({databasePageId}) => {
        const stopped = await webPageStopped();
        if (stopped) return stopped;
        const allowed = databasePageId
          ? await requireAccess(c, store, 'write', databasePageId).then(() => true, () => false)
          : (await store.decideCreateAccess(c.get('principal'))).canWrite;
        return allowed ? null : 'This agent may not add anything there.';
      };
      const logWebAddress = async (address: string, redirected: boolean): Promise<string | null> => {
        const refused = await store.noteWebAddress(agentToken.id, c.get('principal'), address, redirected);
        if (!refused) return null;
        return refused === 'off' ? WEB_PAGES_OFF
          : `This agent has asked for ${WEB_PAGE_LIMITS[refused]} web pages in the last ${refused === 'hour' ? 'hour' : '24 hours'}, which is the most it may. Nothing was requested.`;
      };
      const server = createOpenBookMcpServer(client, {refuseWebPage, webPageStopped, logWebAddress});

      // Stateless transport: no session id to hijack, no per-session memory growth, and
      // (JSON mode) a single buffered JSON response per request. A fresh transport +
      // server is required PER request in stateless mode (the SDK rejects reuse). No
      // sampling / roots / elicitation handlers are registered.
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      await server.connect(transport);
      try {
      // `handleRequest` fully resolves the (buffered) JSON response before returning in
      // JSON mode, so the server/transport can be torn down immediately after.
        return await transport.handleRequest(c.req.raw);
      } finally {
        void server.close().catch(() => {});
      }
    });
}
