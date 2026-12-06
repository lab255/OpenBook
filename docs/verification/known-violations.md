# Known violations and contract drift

Read [the verification policy](README.md#35-known-violations) before changing a
`KNOWN VIOLATION` test. These tests assert the undesired outcome; a repair must
remove/update the row and turn the reproduction into a positive assertion.
Severity below is a triage judgment, with the deployment and trigger stated
explicitly. The W8 mechanisms were reproduced on real Postgres by PR #461 CI;
they are not merely model predictions. W3-PG adds a separate concurrency case.

| ID | Severity / impact | Backend and trigger | Shortest trace / reproduction | Decision needed |
|---|---|---|---|---|
| W8-CHECKPOINT | **High — silent metadata/content-facet loss** | External Postgres, server persistence enabled (`OPENBOOK_SERVER_PERSIST` or `serverPersist`, **default off**), concurrent rename or snapshot-facet save. | Checkpoint reads old `name,data` → concurrent metadata write commits → checkpoint spreads the stale snapshot and passes its old name to `upsertPageTx`. Name is reverted; the same stale spread covers `values`, `names`, and other non-blockdoc facets. `writePath.pg.ts` asserts name, values and names; `write-rmw.test.ts` only restates the hypothesis. | Serialize the metadata read through checkpoint, or write only checkpoint-owned fields. |
| W3-PG | **High — corrupt tree / recursive-query risk** | External Postgres; two concurrent opposite `movePage` calls, no experimental feature needed. PGlite serializes these transactions. | Separate roots A,B → both cycle checks see no descendant → A moves under B → B moves under A. Reloaded parents form a cycle. `write-move.test.ts`, `writePath.pg.ts`; `store.ts: movePage`. Recursive `UNION ALL` consumers can then fail to terminate. | Serialize the cross-page cycle decision and moves; a lock on just each moved row is not enough. |
| W4-GAP | **High — hidden trash can be purged unseen** | Both SQL backends; **API/in-process-ID-only precondition**: restore a leaf beneath a trashed middle page. The UI exposes only roots from `listTrash`, not this leaf action. | Three-page chain: trash middle → restore leaf by ID → trash root → restore root. Leaf remains trashed, absent from the trash list; retention purge can delete it without a separately visible trash item. `writeTree.conformance.test.ts` verifies the HTTP leaf restore, hidden list state and purge; `write-tree.test.ts` finds the four-step trace. | Define nested-restore semantics, then traverse older trashed ancestors when selecting a batch or prevent the unsupported operation. |
| W4-COLLISION | **Medium — independently deleted pages reappear** | **PGlite:** rapid separate store calls (agents, MCP, scripts, desktop LocalDataClient) or concurrent DELETE routes. `now()` collisions are frequent at millisecond resolution in measured runs. On external Postgres an equal timestamp remains theoretical/rare here, not measured. | Trash child → independently trash parent in the same clock millisecond → restore parent restores child too. `writeTree.conformance.test.ts` runs 80 untouched-clock trials through separate store calls and 80 through concurrent HTTP DELETEs, prints hit rates, and fails if no collision reproduces. The earlier shared-transaction construction was not a production trigger. | Give each trash operation a batch ID independent of time. |
| W2-PUBLISH | **Low — avoidable work, log noise and mirror enqueueing** | Both backends, identical HTTP PUT. Search invalidation needs an AI service; mirror enqueueing needs an enabled book mirror. The holding no-op claim is only about **PageStore.upsertPage**, not the HTTP route. | Seed page → PUT identical stored snapshot. Page row/xmin/updated_at and versions stay unchanged, but the route publishes a page, calls `listPages`/publishes the list, invalidates search, inserts `edit_log`, and enqueues a mirror write. `writeHttp.conformance.test.ts` uses real `startServer` wiring and spies on these effects. Enqueueing does not claim a guaranteed changed file. | Carry a no-op signal to side-effect wiring, or narrow the no-effect contract. |
| W8-STAMP | **Low / cosmetic — attribution metadata changes** | External Postgres; concurrent same-content saves based on the same old snapshot. | A reads old → B reads old → A writes new content as A → B writes identical content as B. The two responses disagree on the unchanged block's author. `writePath.pg.ts`; `upsertPageTx` prior-data read. | Serialize stamping or explicitly revise attribution semantics. |
| W8-COALESCE | **Low / cosmetic — duplicate history/storage noise** | External Postgres; concurrent content saves in one coalescing window. | Both capture snapshots see no recent version → both commit the same prior snapshot as separate versions. `writePath.pg.ts`; `upsertPageTx` `INSERT ... SELECT ... NOT EXISTS`. | Serialize the coalescing decision/capture per page. |
| W6 | **Documentation/capability drift, not a demonstrated shipped-client concurrency defect** | Both backends; a synthetic client sends a legal positive `expectedRev` despite no returned `rev`. No shipped caller currently sends that field. | Instance advertises `writeContract: 1`; page lacks `rev`; PUT with `expectedRev: 1` is accepted and the field ignored. `writeHttp.conformance.test.ts`. The accepted contract **spike** changes no runtime behavior; revision implementation belongs to unlanded CWD-2. SDK `InstanceInfo` documents the flag as durable-write/idempotent-replay capability, while the spike also requires revisions. | **Amend the document or implement rev**, reconciling flag meaning. Do not turn this diagnostic into a two-writer CAS assertion against `expectedRev: 0` (which the spike defines as invalid input). |

Evidence limits:

- Tree replay deliberately overwrites `deleted_at` with model stamps after each
  trash (after checking which rows were trashed). **It masks timestamp collisions**;
  the separate untouched-clock store/HTTP trials carry W4-COLLISION evidence.
  Reported hit rates are empirical and timing-dependent, not a portable probability.
- Ledger replay/fingerprint/probe predicates encode their answers by construction;
  the ledger models are **trace generators/consistency checks**, not independent
  safety evidence. The API generator has no invariants. The real-store replay is
  the evidence. PGlite schedule exploration reduces to serial transaction orders
  because the real transaction mutex remains in place.
- The W8 scalar models restate hypotheses. Their Postgres tests carry the evidence.
  The restore variant now compares actual cleared row IDs with the pre-transition
  batch membership, rather than assigning `actual = expected`. Neither that tiny
  model nor the one real restore/retrash example proves every restore/purge race.
- Postgres rendezvous have deadlines and a fault sink. Stable-prefix matching
  recognizes appended locking clauses. On a locking read, pauses are cancelled
  **before** acquiring the lock, so repaired code runs to the final-state check.
  Three real-Postgres `FOR UPDATE` mutations verify the intended “fixed?” message.
