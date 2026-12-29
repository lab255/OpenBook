# LAN-hosted web UI (STAB-7)

When you turn on **Open to this network** in the desktop app (Settings → Sharing →
_This network_), the OpenBook sidecar now serves the **full web
app**, not just its `/api`. Anyone on your network can open the address in a plain
browser — no OpenBook install needed:

```
http://<your-lan-ip>:4319/
```

That panel says beforehand how many pages this opens, and shows the address (with a Copy
button) once it is on. The app it serves is
the ordinary OpenBook web UI, talking to the sidecar's same-origin `/api`, so every
browser on the LAN opens the **one shared library** on your machine (not
a private per-browser copy).

## What opens there: public pages, view only

Another device on the network can view **exactly what anyone with the link can open**, and
nothing else. The rule is the one the web address uses for a visitor who isn't signed in:

| Default access (Settings → Sharing) | A device on the network can view |
| ----------------------------------- | -------------------------------- |
| **Anyone can view** or **Anyone can edit** | every page, unless a page says otherwise |
| **Only published pages** | public pages |
| **Private (members only)** | nothing (401) |

Rows of a database open with its page. If the web address asks everyone to sign in, the
network still doesn't: the panel says so.

Everything else is refused (403, code `network-view-only`, with a sentence that says where to
go instead), whatever the request carries: signing in, agent tokens, MCP, comments, edits,
sending a form, page history and exports. The one request that isn't a `GET` and still
answers is search (`POST /api/ai/search`): it changes nothing, and finds what the same visitor
would find at the web address. People and apps that need more use the web address (Settings → Sharing → _Publish to the web_). It works on the same
network too, but needs an internet connection.

The desktop app asks for this with `--network-view-only`, and the server enforces it in
`packages/server/src/networkView.ts`, which lists every route that answers. Two things are
not affected:

- **This computer.** The port also covers `127.0.0.1`. Requests from the same computer that
  carry an agent token, and the app's own, work as they do on the local agent port. They must
  use `127.0.0.1`: at the computer's network address they count as coming from the network, and
  the refusal names the address that works.
- **Servers you run yourself.** Without the flag, a server signs people in and accepts
  tokens on its port as before.

There is **no access token on the LAN web bind** — this is enforced, not just the
default. A LAN publish is deliberately **tokenless**: publishing always serves the web
UI, and the shared-secret gate runs *before* the guest gate, so a token would `401`
every `/api` call the served shell makes and leave an empty page. The desktop never
mints or passes one on publish, and the server refuses to combine a served UI with an
access token at all (`createApp` throws — see `uiDir` × `accessToken` in `app.ts`). The
browser opens straight into the public pages.
Only open a library to networks you trust — the panel says the same.

> Opening a library to the network requires a **claimed** instance (an owner), matching
> the existing exposure-safety rule for binding beyond loopback. Until then the toggle is
> off and says why. If the server ever has to refuse the network bind, it exits with code
> 78 and the desktop app starts it again with network access off.

### What a visitor sees

`GET /api/instance` answers with `networkViewOnly: true`. The app then shows one line that says
the library is view only on this network, and hides what can't work: Share, Trash, new pages,
comments and the settings of the library. The same goes for the OpenBook app on another computer
that opened the library by its network address. If a library turns view only while someone is
typing, what isn't saved stays on the page, is marked as not saved, and can be exported.

App versions before this one don't know the code. With a sign-in they report that the library
can't be reached; the web address keeps working for them.

## Developing against it

The desktop bundle ships the UI as a Tauri resource and hands the sidecar its path
via `OPENBOOK_UI_DIR` **only while the library is open to the network**. To exercise the same
serving path locally without a full desktop bundle:

```bash
# 1. Build the client-only static export and stage it (packages/web/out + the
#    Tauri resource dir). Sets NEXT_PUBLIC_OPENBOOK_SAMEORIGIN=1 for you.
pnpm run build:web-ui

# 2. Start the sidecar pointed straight at the export, on a spare port.
OPENBOOK_UI_DIR=packages/web/out \
  node packages/server/dist/bin.js --data-dir /tmp/ob-lan --host 127.0.0.1 --port 4319

# 3. Open it in any browser.
open http://127.0.0.1:4319/
```

`OPENBOOK_UI_DIR` is read by the server as the fallback for `AppOptions.uiDir`; when
it is unset the sidecar is API-only and every UI path 404s exactly as before. Note that
`uiDir` and `accessToken` (`--access-token` / `OPENBOOK_ACCESS_TOKEN`) are **mutually
exclusive** — `createApp` throws if both are set, since a token-gated bind can't serve
a tokenless UI without 401ing its own `/api` calls. Serve the UI, or gate with a token;
never both.

### How it fits together

- **`NEXT_PUBLIC_OPENBOOK_SAMEORIGIN=1`** flips `packages/web/next.config.js` to
  `output: 'export'` — a client-only static bundle that talks to the sidecar's
  same-origin `/api` (the same code path a forwarded site uses).
- **`scripts/build-web-ui.mjs`** (`pnpm run build:web-ui`) runs that export and
  stages `packages/web/out` → `packages/app/src-tauri/resources/web-ui`, wired into
  `bundle.resources` and Tauri's `beforeBuildCommand` alongside `build:sidecar`.
- **`packages/server/src/ui.ts`** (`mountUi`) is a `uiDir`-gated `GET *` catch-all,
  mounted **last** so it never shadows `/api`, `/health`, MCP, SSE, or plugin routes.
- **`packages/app/src-tauri/src/main.rs`** resolves the bundled `web-ui` resource and
  passes `OPENBOOK_UI_DIR` to the sidecar **only when published** on the LAN.
