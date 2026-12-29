# LAN-hosted web UI (STAB-7)

When you turn on **Local network access** in the desktop app (Settings → Sharing →
_Local network access (advanced)_), the OpenBook sidecar now serves the **full web
app**, not just its `/api`. Anyone on your network can open the address in a plain
browser — no OpenBook install needed:

```
http://<your-lan-ip>:4319/
```

The address is shown in that same panel (with a Copy button). The app it serves is
the ordinary OpenBook web UI, talking to the sidecar's same-origin `/api`, so every
browser on the LAN opens the **one shared library** on your machine (not
a private per-browser copy).

## What opens there: public pages, view only

Another device on the network can view **exactly what anyone with the link can open**, and
nothing else. The rule is the one the web address uses for a visitor who isn't signed in:

| Default access (Settings → Sharing) | A device on the network can view |
| ----------------------------------- | -------------------------------- |
| **Anyone can view** or **Anyone can edit** | every page without its own setting, and public pages |
| **Only published pages** | public pages |
| **Private (members only)** | nothing (401) |

Everything else is refused (403), whatever the request carries: signing in, agent tokens,
MCP, comments, edits, sending a form, page history and exports. People and apps that need
more use the web address (Settings → Sharing → _Publish to the web_). It works on the same
network too, but needs an internet connection.

The desktop app asks for this with `--network-view-only`, and the server enforces it in
`packages/server/src/networkView.ts`, which lists every route that answers. Two things are
not affected:

- **This computer.** The port also covers `127.0.0.1`. Requests from the same computer that
  carry an agent token, and the app's own, work as they do on the local agent port.
- **Servers you run yourself.** Without the flag, a server signs people in and accepts
  tokens on its port as before.

There is **no access token on the LAN web bind** — this is enforced, not just the
default. A LAN publish is deliberately **tokenless**: publishing always serves the web
UI, and the shared-secret gate runs *before* the guest gate, so a token would `401`
every `/api` call the served shell makes and leave an empty page. The desktop never
mints or passes one on publish, and the server refuses to combine a served UI with an
access token at all (`createApp` throws — see `uiDir` × `accessToken` in `app.ts`). The
browser opens straight into the public pages.
Only turn Local network access on for networks you trust — the on-panel warning says
the same.

> Turning on Local network access requires a **claimed** instance (an owner), matching
> the existing exposure-safety rule for binding beyond loopback. Until then the toggle is
> off and says why. If the server ever has to refuse the network bind, it exits with code
> 78 and the desktop app starts it again with network access off.

## Developing against it

The desktop bundle ships the UI as a Tauri resource and hands the sidecar its path
via `OPENBOOK_UI_DIR` **only while Local network access is on**. To exercise the same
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
