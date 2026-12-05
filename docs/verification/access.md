# VER-5 access audit

Audited at: `af72550c`. No production behavior or production source lines change.

## Decision domain and golden schema

`packages/verify/src/models/access.ts` is an independent finite specification.
It imports SDK **types only**; its explorer accepts an injected decision function.
The SDK conformance test injects the real `authorize`, explores the same domain,
and regenerates the golden byte-for-byte. The model test independently regenerates
that same golden from the specification.

The domain has **943,488** points: 2 principal kinds × 6 verification modes ×
6 roster/ownership cases (none, owner, admin, viewer, invited, suspended) ×
2 claim states × 3 guest policies × 4 effective visibility scopes ×
2 principal-issuer authority relations × 273 ordered ACLs.
There are 16 ACL atoms: subject matches/does not match, or email matches/does not
match with pinned/foreign/absent entry issuer, each at read/write level.
ACLs include the empty list, all 16 singletons, and all 256 ordered pairs,
including duplicates. Email comparison includes case normalization.

This is an **abstract, caller-consistent domain**, not all arbitrary malformed
`AccessCtx` objects. Dormant and non-JWS roster roles resolve to null; PATs have
no persona email. Absent authority/email are represented by nonmatching email
grants. Visibility is the already-resolved scope, not the ancestor resolver;
`page.visibility` is not used by `authorize`. Arbitrary strings, invalid XOR ACL
keys, inconsistent caller-supplied roles, and more than two ACL entries are outside
this bound. A3's guest class is unauthenticated verification modes, not a
`kind:'guest'` string attached to an otherwise authenticated principal.

`access.golden.json` is ordinary JSON, schema version 1:

- `contexts[i]`: `{principal, ctx, roster}`. A missing `ownerSubject` means unclaimed.
- `acls[j]`: ordered array of zero to two SDK-shaped ACL entries.
- `decisions[k]`: `{canRead, canWrite, reason}`.
- `rows[i][j]`: one ASCII character; `charCodeAt(0) - 65` indexes `decisions`.
  Thus the full input is context `i`, page `{visibility:ctx.effectiveVisibility,
  acl:acls[j]}`, and the output is the indexed decision. This is lossless, not a digest.

Regenerate deliberately with:

```sh
REGENERATE_ACCESS_GOLDEN=1 pnpm --filter @book.dev/verify exec vitest run src/models/access.test.ts
```

Normal tests never rewrite the golden. Each verification-mode partition asserts
157,248 states, zero transitions (a static decision relation), and complete search.
The six partitions cover every point. Mutation probes separately break A1–A5.
A5 removes all nonmatching subject entries from every bounded ACL, covering
addition/removal locality within this domain; it is not an unbounded proof.

## Mirrors

Server conformance uses real roster storage, including dormant rows, and the same
943,488 page inputs. `blanketRead !== null` must equal `authorize.canRead`;
`listingPrivileged` implies read; effective owner/admin implies write.
Viewer is not equated to a universal write denial because an ACL can grant write.

UI conformance uses the same domain. Admin implies write. Coarse write differences
are explicitly limited to optimistic signed-in/owner-subject hints and pessimistic
viewer or non-owner PAT cases; they are not enforcement defects. Owner settings
also expose unclaimed setup. These tests do not exercise React loading/error
states, redaction transport, or stale UI caches.

## Route inventory and its limits

`packages/server/src/access-route-inventory.json` covers 141 method/path pairs
registered by the real Hono application, with AI, OIDC, MCP, plugin, token and UI
routers enabled. Multiple handlers for one pair are one route. Global middleware
registrations are excluded; endpoint `ALL` registrations remain included.
Every entry declares a gate, enumeration flag and explicit allowed PAT scopes.
A newly registered route without a reviewed entry fails set equality.

The status matrix covers 11 principal classes × 141 entries = 1,551 requests:
guest, stranger, active viewer, suspended admin, ACL reader, ACL writer, active
admin, owner, trusted local owner, owner-bound read PAT and owner-bound write PAT.
The `ALL /api/mcp` registration is exercised as POST. The sweep supplies real
methods and JSON fixtures, and separately requires exact scope-gate denial bytes
for inventory-declared PAT exclusions. Rate limiting cannot mask a refusal.
Page/database nonreader existence probes compare response bytes as well as status.

This is a finite fixture audit, **not a proof for every payload/configuration**.
Some privileged probes reach validation or deliberately unavailable services
(501/503); those statuses do not prove successful privileged operations. The AI
engine is off, external downloads are stubbed, OIDC discovery is offline, optional
backup/roster/MCP-client services are absent, and ledger business invariants are
outside this card. A status golden records these distinctions; it is not a license
to replace the explicit denial checks. Gate classes can be composite: page creation
also supports write-gated upsert, and inference applies provider-dependent gates.

The inventory drives all 11 marked enumeration surfaces, including list, trash,
graph, backlinks, search, database rows and initial live/list/row stream frames;
admin export and ledger discovery are included. Live subsequent event revocation
is checked separately. Enumeration tests include readable unlisted pages, an
unlisted trash root and an unlisted database row, plus positive controls.

Regenerate the HTTP status matrix only after reviewing behavior:

```sh
REGENERATE_ACCESS_STATUSES=1 pnpm --filter @book.dev/server exec vitest run src/accessRoutes.conformance.test.ts
```

## Revocation, trash and capabilities

Each revocation experiment opens a real page SSE response and waits until the
subscription is registered and warms its decision cache. Two concurrent tasks revoke and publish, each with
one scheduler pause; all six schedules run with `complete === true`. PAT revocation
has a counterexample; roster and ACL removal suppress publications started after
revocation. Stale-gate mutations break those checks. These bounds do not explore
internal DB awaits or promise races inside the cache, and do not claim JWS expiry
or issuer revocation behavior.

Every registered `/api/pages/:…` route is requested on a freshly trashed page;
versions use a real saved version. A11 counterexamples are pinned. Restore is
explicitly intended and not itself a violation. A12 characterizes parent move, trash,
restore and purge affecting an unreadable child, without labeling it a defect.

A13's block-form model enumerates 1,024 combinations of ten boolean guards and
both submission/upload operations (2,048 real gate calls). All 2,045 denials have
identical 404 JSON bytes; three calls grant the designated operation. Each guard
has an omission mutation. A second conformance enumeration covers 64 combinations
of the six database-form capability guards. Persistence reads are stubbed here;
the exhaustive claims are gate-level. A real HTTP example additionally creates
exactly one row, stages exactly one upload without another row, and refuses general
page/schema/row writes carrying that capability. A fresh PageStore reads the SQL
state and an injected extra-row mutation breaks the count check. This is not an
unbounded exactly-once, upload-budget, rate-limit, malformed-payload or single-use
token claim. Capabilities authorize an
operation, not general page writes, and are not consumed as single-use tokens.

See [known-violations.md](known-violations.md) for counterexamples. A13 integration
scope and broader malformed payloads retain their existing example suites.
