# Sharing/access contract amendment

> The base OB-182 contract is not present in `origin/main` (it was removed by the
> public-repository hygiene change). This file therefore restores only the new
> amendment below; none of the removed contract text is reconstructed or changed.

## 9. FORM-1 — page-scoped form-submission capabilities

This section is the normative capability/access amendment. See
[`docs/forms.md`](forms.md) for the user workflow and the
[Forms architecture section](../ARCHITECTURE.md#forms) for the implementation
map; both point back here rather than restating the authorization contract.

An anonymous form submission is authorized by a capability stored in the form
block's persisted props: `{formId, submissionKey, enabled, databaseId, schema}`.
The v1 endpoint is page-scoped —
`POST /api/pages/:pageId/forms/:formId/submissions` — so the server reads that
single page and scans for a matching `type:'form'` block in
`PageSnapshot.blockdoc.blocks`, the raw recursive
JSON written by the block editor's `encodeSnapshot`; `editorjs` is only the export
projection and is not authoritative for form props/children. The server never
performs a full-library form-id scan and no form-definition table is introduced.
Submission keys are crypto-random, 256-bit,
unpadded base64url values. Keeping the key in readable page props is acceptable:
anyone who can read the published page already has permission to submit to that
form. The capability is not intended to be secret from readers; it prevents
probing and submitting to an otherwise unreachable page/form. Regeneration is a
normal author edit of the form props.

This capability is deliberately **not** a new rung in `authorize()`. It grants
only the form row-create operation and cannot grant page read or write. The
server-side form gate first requires an existing, enabled, unambiguous form and a
constant-time key match, then reuses the request principal's existing
`store.decidePageAccess` result for READ of the host page. An anonymous caller
therefore submits only when an anonymous principal can read that public page;
an authenticated caller may submit when that caller can read it, but still needs
the same form key. Visibility inheritance, ACL/role resolution, the forwarded
request posture, and the `guestAccess:'off'` floor all remain owned by the one
existing page decision. In particular, `guestAccess:'off'` denies every
unauthenticated submission even when the page is public and the supplied key is
valid. The target database must exist and be hosted by the same page; this
fail-closed binding prevents edited props from becoming a confused-deputy write
into an unrelated database. Server-managed databases (including every ledger
database) are also denied inside this same gate, before the generic row writer's
managed-database error can expose a distinct response.

No-such-page, no-such-form, duplicate/malformed form definitions, disabled form,
wrong or missing key, unreadable host page, foreign/missing target database, and
the `guestAccess:'off'` floor, a managed target database, and a reached submission
ceiling all return the identical `404` JSON bytes
`{"error":"form not found"}`. A caller cannot use response status or body as an
existence oracle. The guest-mutation CSRF posture is unchanged: an anonymous POST
must carry `X-OpenBook-Client` (or the existing non-simple Authorization header)
and otherwise returns `403`; embed-anywhere submission is explicitly out of scope
for v1. The request also carries a client idempotency key, atomically claimed in
the existing `write_keys` ledger under the page+form capability namespace, so a
replay returns the original `201` result and row rather than creating another.
Rows record validated/projected values plus the reserved `sys_form_submission`
`{formId, submittedAt}` provenance marker; anonymous submissions assert no
verified author. The shared `FormSchema` validator applies the field semantics
before row creation. The JSON envelope remains limited to 100 top-level fields,
depth 8, 16 KiB per value, 128 KiB total values, a 200-byte idempotency key after
trimming, and a 160 KiB raw request body.

The gate counts the target database's non-deleted rows before creation. It denies when the count is
greater than or equal to the form schema's non-negative integer `maxSubmissions`;
when that field is absent, the instance default is the documented constant
10,000 submissions per form. A malformed override fails closed. The default is
not instance-configurable. FORM-6 additionally applies the shared upload+submit
fixed-window rate limits defined in `packages/server/src/formAccess.ts`.

**FORM-6 asset-upload carve-out (implemented).**
`POST /api/pages/:pageId/forms/:formId/uploads` accepts the same page+form
capability to stage a files-field upload without granting general page/database
or asset write. It re-runs the enabled-form, constant-time-key and host-page READ
gate. Opaque staged tokens are field/form-bound and become ordinary asset URLs
only when the idempotently created submission row claims them; unclaimed uploads
remain unreadable and are removed after the orphan TTL. The browser and server
share the public limits in `packages/sdk/src/forms.ts` (5 MiB/file, 5 files per
submission, 10 MiB staged and 50 MiB retained per form, 30-minute orphan TTL).

> Future-surface fence: OG metadata, sitemaps, and RSS do not exist today; each MUST consult `listed` when built.

## 10. Sharing a page with the pages under it

A page's general setting and each person added to it apply to that page alone,
unless they are marked to include the pages under it (`under`). Then they also
reach every page and database row below, including ones added or moved there
later. The rules are in `packages/server/src/pageAccess.ts`, and every read
decision goes through them.

**What a page is open to, and what it hands on.** "Above" is what the page above
hands on. A narrower setting always wins over a wider one.

| The page's own setting | Open to | People from above | Hands on, without `under` | Hands on, with `under` |
| --- | --- | --- | --- | --- |
| None (`inherit`) | The setting from above, else the library's | Reach it | The setting and the people from above | Its `under` setting, no wider than it is open to, and the people from above |
| `public`, `authenticated`, `members` | Its own setting | Reach it | The setting from above, no wider than its own, and the people from above | Its `under` setting, no wider than its own, and the people from above |
| `restricted` | The people added to it | Don't reach it | The setting from above, no wider than the library's, and nobody from above | `restricted`, and nobody from above |
| Any, kept separate (`ownAccess`) | Its own setting, else the narrower of the library's and the one from above | Don't reach it | The setting from above, no wider than the library's, and nobody from above | Its `under` setting, no wider than it is open to, and nobody from above |

- The people added to the page itself always reach it. They are handed on with
  the level stored in their own `under`, no higher than their level on the page.
- A page whose `under` setting is `restricted` hands on nobody from above,
  whatever its own setting is.
- "Above" is different for a row, but only for its setting. If its database's page
  has a setting of its own, the row takes that one, or that page's `under` setting
  if it is narrower. If the page has none, the row takes what is handed on to it
  like any page, else the library's. So where only a page with a database is
  closed, and not the pages under it, its rows are closed as well, but not the
  rows of a database on one of those rows.

**Who a change may let in.** Nobody can newly open or change a page that the
change did not name. If the new tree would let somebody in, that page is kept as
closed as it was:

- If only its general setting would open, and it had that from a page above, it
  gets the setting it had as its own. The people from above can still open it. This
  is for pages that stay in their place and weren't open to added people only.
- Otherwise it is kept separate (`ownAccess`), with the setting it had if that is
  necessary. It then loses the people from above. A page that had the library's
  setting goes on following it, no wider than its place, so a stricter default
  closes it.

The Share dialog says how many pages of each kind there will be before the change
is made (`keeps` in the answer of `GET /api/pages/:id/sharing`). It counts those
the person can open, and says "at least" if there are others. The pages under one
of them are not counted if they need nothing themselves. `lose` is the number of all the
pages under it that the person making the change could no longer open, also where none of
them needs anything, and the dialog says so.

**When a page stops sharing its setting** with the pages under it, they have what
their place gives them, but never more than before. `underAfter` in the same answer
says what that is: the library's default, or what a page above hands on.

| Change | Names |
| --- | --- |
| A new setting for a page, with `under` or `underForAll` left out or `false` | That page |
| The same with `true` | That page and all pages and rows under it. With `inherit` they take what their place gives them |
| `ownAccess: false` and nothing else | That page and all under it |
| A person, with `under` left out or `false` | That page |
| A person, with `under: true` | That page and all under it |
| A move without `confirm` | Nothing |
| A move with it | The pages it was confirmed for |
| A person removed, or a page moved to the trash | Nothing |
| A person who was added by email signs in | Nothing. They keep the highest level they had on each page |
| A new page or row | Itself. It has what its place gives it |
| A copy, a restored page | Nothing |
| An import without shares | Nothing |
| A backup with its shares | Every page it brings, as open as it was in the backup |
| A new default for the library | Every page that has the library's setting, or is held back by it |

- A page or row in the trash is never named.
- A live row that has nothing of its own is named together with its database's page,
  as long as that page has no `under` setting before or after the change.
- This is about the pages there are. One that is added later follows its place:
  after "this page only", the pages already under it stay closed, but a new one
  opens to whoever its place is open to.
- A change needs the right to change every page it opens, and every page it names
  that gets something from it. A change that opens no other page needs only the
  right to change that one page, also when others get their setting from it.

What the tests cover:

- `pageAccessRules.test.ts` compares the first table, written again from this document,
  with the code on random trees.
- `pagesUnderRandom.test.ts` checks the second table on random trees with random
  changes, made by the owner and by people who can change some of the pages: new
  settings, people added and removed, moves without `confirm`, the trash, copies in
  the same place, and new pages and rows, also in a page that was just moved. It
  also checks that nobody is refused without a reason, and the numbers in `keeps`.
- `pagesUnder.test.ts` has examples of the rest: moves with `confirm`, copies made
  by others than the owner, imports and backups, email invitations, agent tokens, and an older version
  writing to the library.

- **Shares made before this existed** are not marked. They keep opening exactly
  the page they opened, until somebody includes the pages under it.
- **What is handed on is stored by itself**: the setting, and each person's level,
  for the pages below. It never counts for more than the page's own. An update
  that doesn't mention `under` leaves it at what the page handed on until then, or
  closes the pages below along with the page. `under: false` always ends it.
  `underVisibility` in the answer is the setting handed on, where that isn't the
  page's own.
- **Pages that stay out.** Nothing from above reaches a page set to "only people
  added here", or one that is kept separate (`ownAccess`). A page with another
  setting of its own keeps it, but people added above still reach it. The ledger
  is shared page by page.
- **Before sharing,** `GET /api/pages/:id/sharing` lists the pages that would be
  included and those that would not. The answer leaves out pages the caller can't
  open. It names people from above to somebody who can change the page they were
  added to, and gives others their number.
- **Who may include them.** Somebody who can change every page that opens. Others
  can share just the one page. A page in the trash is never opened this way: it
  is kept separate, and says so when it is restored.
- **Moving a page** ends what it had from its old place, and keeps what is its
  own. A move opens the page to nobody new unless it carries the `confirm` value
  from `GET /api/pages/:id/move-access`, which stands for exactly the people
  shown. If they have changed since, the move is refused with a 409.
- **Copies.** A page or row made with `copyOf` starts with the original's own
  setting, or with that of its place if that is narrower. It is kept separate if the
  original is, and there is something at its place to stay out of. It is on no list if the
  original is on none. Nobody is added to it but the person who made it, where
  they couldn't open it otherwise.
- **Agent tokens** can't share. A page or row they add under a shared page stays
  out of the share, unless agents may edit that page directly. Their moves never
  open a page. Rows that the built-in assistant adds follow the same rule.
- **A row that waits to be shown** is open to nobody from above until somebody accepts
  it. The suggestion says who that lets in, by the rule on names above (`wouldReach`).
- **Whoever a page is shared with from above is one of its people.** They see its
  comments and suggestions and files that wait for review, and they keep the page while it
  is in the trash. Whoever only reaches it through a general setting from above does not.
- **Search** ranks the pages that somebody could find in the lists, by the same rules.
- **Proposals.** A page, row or database that an app proposes isn't in the
  library until a person accepts it who may make it: for a row, whoever can edit the page
  it waits on; for a page or a database, somebody of them who may also add pages to the
  library. It then opens
  to nobody but the members: it stays out of the share around it. Where only
  invited people can open what is there, where visitors could open it anyway, or where its
  database is shared, it starts out for invited people only, and that is its own setting:
  opening the library or the pages around it later doesn't open it. One that opens to the
  members stays open to them when the page above is limited later, and the sharing dialog
  lists it as left out. The files it shows go with it to the new page.
- **Imports** open no page because of where it lands. A backup brings its own
  shares back as they were.

**Going back to an older version.** Versions before this one don't know what a page
shares with the pages under it. There, a page that is closed only because of a page above
it follows the library's default. So before going back, set such pages to "Only people
invited" one by one. The same goes for restoring a backup from this version in an older one.
Pages that were moved or opened there have what their place gives them once this version
runs again: a page moved under a shared page is open to its people, and the pages under a
closed page inside a shared section open with that page.
