# Development

## Prerequisites

- Node.js `^22.14.0 || >=24.10.0`. `.nvmrc` pins Node 24.
- [pnpm](https://pnpm.io/installation). The repository pins the version.
- Bun `1.3.14` for the server sidecar.
- A [Rust toolchain](https://www.rust-lang.org/tools/install) for the desktop app.

## Setup

```sh
corepack enable
pnpm install
pnpm dev
```

`pnpm dev` starts the SDK, server, UI, web, and desktop development loops.
`pnpm build` is a full production build.

Don't give development builds to others. They use a server that you start by hand, and
such a server takes a new owner without the question that the released app asks.

## Storage and server

OpenBook stores documents as pages: a UUID, an optional name, and JSON data in
Postgres. The desktop and headless deployments use the same TypeScript server.
The desktop bundles it as a Bun sidecar with embedded PGlite. Headless
deployments use external Postgres.

The web app, desktop app, and server share types and the HTTP client through
[`@book.dev/sdk`](packages/sdk/README.md).

- [`packages/sdk`](packages/sdk/README.md): shared types and `HttpDataClient`.
- [`packages/server`](packages/server/README.md): Hono API and page store for
  embedded or external Postgres.

Run the headless server:

```sh
OPENBOOK_DATABASE_URL=postgres://user:pass@host:5432/openbook \
  pnpm --filter @book.dev/server dev
```

Without `OPENBOOK_DATABASE_URL`, the development server uses embedded PGlite.

Claim the library before you put the server behind your own proxy.

### able OIDC sign-in delegation

Set both `ABLE_OAUTH_CLIENT_ID` and `ABLE_OAUTH_CLIENT_SECRET` on the server to
replace the default account-service sign-in entry point with the server-side
able OAuth 2.1/OIDC flow. If either value is absent, the two able auth routes are
not mounted. The confidential-client secret remains server-only and is never
returned through the settings/API surface. Rotating it invalidates existing
encrypted able OIDC state, refresh tokens, and bridge-key material.

The production issuer defaults to `https://account.able.online/api/auth`.
Self-hosted and test deployments may override it with `ABLE_OAUTH_ISSUER`, and
may independently set `ABLE_OAUTH_DISCOVERY_URL`. The registered local callback
is `http://localhost:4319/api/auth/oauth2/callback/able`.

For local development, keep credentials in the git-ignored `.env.able.local`
file and load it into the server process; never add that file to a commit.

#### Who confirms email invitations

A page or library shared with an email address opens only for people whose sign-in
service confirms that address. One service has that role, stored as
`emailAuthority` in the instance settings. Signing in with able doesn't change it.

| `emailAuthority` | Who can use an email invitation |
| --- | --- |
| `https://account.book.pub` (default) | People who sign in there. People who sign in with able can't. |
| The able issuer | People who sign in with able, if able's ID token or its userinfo endpoint gives their `email` and `email_verified: true`. Without both, nobody can. |

At startup OpenBook prints a line when some people who can sign in can't use email
invitations. Earlier releases chose able at the first able sign-in. OpenBook leaves
such a server as it is. Its owner should also review who has access, because access
people already accepted stays.

To choose a service, start the server once with a long random secret, using your usual
start command. While it is set, anyone who can reach the server and has it is the owner.

```sh
(umask 077 && openssl rand -hex 32 > ~/.openbook-owner-secret)
OPENBOOK_LOCAL_OWNER_SECRET="$(cat ~/.openbook-owner-secret)" pnpm --filter @book.dev/server dev
```

Then send the setting from another terminal. The pipe keeps the secret out of the
process list:

```sh
printf 'x-openbook-local: %s' "$(cat ~/.openbook-owner-secret)" |
  curl -X PUT http://localhost:4319/api/instance -H @- \
    -H 'content-type: application/json' -H 'x-openbook-client: 1' \
    -d '{"emailAuthority": "https://account.book.pub"}'
```

Delete `~/.openbook-owner-secret` and restart the server without it. To choose able,
wait until somebody has signed in with it once, and send its issuer:
`https://account.able.online/api/auth`, unless you set `ABLE_OAUTH_ISSUER`.

What a change does to earlier email invitations:

- **Shared pages:** people who already opened one keep it. Share the page again with
  anybody who hasn't.
- **Library members:** people who joined by email through the previous service lose
  their role, and invitations still waiting stop working. Remove the address from
  the members first, then invite it again.

An able session whose renewals don't confirm the address again keeps it for about a
day. After that, and after an update from an earlier release, a role given by email can
pause until the person signs in again.

#### Other sign-in services

The services a library accepts sign-ins from are its `trustedIssuers`. The entry for
`https://account.book.pub` comes with the app and can't have other values. When you
send the list, name that entry by its `issuer` alone, next to your own entries. Leave it
out to accept only your own services. Then also set `emailAuthority` to one of them. The
server needs to reach `https://account.book.pub` for the keys the service publishes. To
sign in with test keys during development, add an issuer of your own with them.

## Further reading

- [Architecture](ARCHITECTURE.md)
- [Plugins](PLUGINS.md)
- [Release updates](docs/release-updates.md)
- [Backup and restore](docs/ledger/backup-restore.md)
