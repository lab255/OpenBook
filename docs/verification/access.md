# VER-5 access audit

Audited at: `af72550c`. No production behavior or production source lines change.

## Decision domain and golden schema

`packages/verify/src/models/access.ts` is an independent finite specification.
It owns structural input types and has no SDK dependency; its explorer accepts an injected decision function.
The SDK conformance test injects the real `authorize`, explores the same domain,
and regenerates the golden byte-for-byte. The model test independently regenerates
that same golden from the specification.

The domain has **943,488** points: 2 principal kinds × 6 verification modes ×
6 roster/ownership cases (none, owner, admin, viewer, invited, suspended) ×
2 claim states × 3 guest policies × 4 effective visibility scopes ×
2 principal-issuer authority relations × 273 ordered ACLs.
**95,004 distinct inputs** remain after projecting onto fields read by `authorize`
(348 distinct contexts × 273 ACLs). Principal kind/name/issuer and redundant
roster/claim combinations inflate the generated count; neither count is an
unbounded proof. A test pins both counts.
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
The dormant portion of A4 is not proved by this model: its generator already
nulls those roles. The real server roster resolver supplies that evidence.
A5 removes all nonmatching subject and email entries from every bounded ACL, covering
addition/removal locality within this domain; it is not an unbounded proof.

## Mirrors

Server conformance uses real roster storage, including dormant rows, and the same
943,488 page inputs. `blanketRead !== null` must equal `authorize.canRead`;
`listingPrivileged` equals local OR authenticated owner-subject OR admin; effective owner/admin implies write.
An email-persona roster row also checks bound subject, case-normalized email,
principal issuer, authority pin and JWS status. Viewer is not equated to a universal write denial because an ACL can grant write.

UI conformance uses the same domain. Admin implies write. Coarse write differences
are explicitly limited to optimistic signed-in/owner-subject hints and pessimistic
viewer or non-owner PAT cases; they are not enforcement defects. Owner settings
also expose unclaimed setup. These tests do not exercise React loading/error
states, redaction transport, or stale UI caches.

## Route inventory and its limits

`packages/server/src/access-route-inventory.json` covers 150 method/path pairs
registered by the real Hono application, with AI, OIDC, MCP, plugin, token and UI
routers enabled. Multiple handlers for one pair are one route. Global middleware
registrations are excluded; endpoint `ALL` registrations remain included.
Every entry declares a gate, enumeration flag and explicit allowed PAT scopes.
A newly registered route without a reviewed entry fails set equality.

The matrix covers 11 principal classes × 150 entries = 1,650 requests.
Each principal gets a fresh database, configuration and app. Fixtures seed the
ledger, a referenced audio asset, form view, stored version, row and trash before
requests run. Mutating content requests get fresh resources. Asset upload carries
`pageId` in its query. One app is reused per class; PATs rotate before rate limits.

`testUtils/accessExpectations.ts` declares gate × principal outcomes independently:
`admitted` requires 2xx; `gate-denied` requires the gate's exact status and JSON
error. Middleware guest-write and PAT-scope refusals take precedence. Each protected
route must demonstrate both outcomes or carry an explicit `unexercised` reason in
the inventory: **54 of 135 protected entries are unexercised for admission**;
81 demonstrate both outcomes. Denial assertions still run on unexercised routes; the exception is
only for demonstrating successful admission. The status JSON is solely a change
detector and is regenerated only after declared checks pass.

Everything that runs a model has the gate `AI`: it is for the owner and members,
whatever guests may do and whichever pages somebody was given. Transcription then
also hides inaccessible assets. Search is open to everybody for the pages they can
read, and ranks by meaning only for those who may use AI. Provider-off requests do
not establish that a model runs. Optional services and business payloads not
exercised are identified per route, not treated as successful authorization
evidence. `ALL /api/mcp` is exercised as POST.

The inventory drives all 11 marked enumeration surfaces, including list, trash,
graph, backlinks, search, database rows and initial live/list/row stream frames;
admin export and ledger discovery are included. Live subsequent event revocation
is checked separately. Enumeration tests include readable unlisted pages, an
unlisted trash root and an unlisted database row, plus an owner positive control on every surface. An empty response cannot pass.

Regenerate the HTTP status matrix only after reviewing behavior:

```sh
REGENERATE_ACCESS_STATUSES=1 pnpm --filter @book.dev/server exec vitest run src/accessRoutes.conformance.test.ts
```

## Revocation, trash and capabilities

Each revocation experiment opens and warms a real page SSE or `/api/live`
response. It checks two sequential endpoint orders: revoke then publish, and
publish then revoke. The earlier six scheduler runs collapsed to those two orders;
there is no internal race exploration or L4 claim. PAT revocation leaks in the
revoke-first order on both channels. Roster and ACL removal suppress the next
publication; a seeded stale-allow observation breaks that check.

Trash is not a violation: the documented decision deliberately ignores trash,
while main-page retrieval filters deleted rows. Read sub-route probes check that
trash grants nothing beyond the page's own read/write decision, including reader
refusal on the write-gated ACL endpoint. Separately, writer PUT/PATCH, visibility,
comment and suggestion creation on trash succeed: an owner decision, not a defect.
Relay updates return 204 but remain non-durable on trash even with the persister
enabled and flushed; a fresh store still sees no live page and SQL data is unchanged.
A12 characterizes subtree operations affecting an unreadable child.

A13 is an **L1 exhaustive truth table**, not L3: the model's baseline implication
is X ⇒ X, so independent evidence comes from the real gate conformance. It enumerates 1,024 combinations of ten boolean guards and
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
