# Known violations

Defects found by verification and not yet fixed. See
[the design](README.md#35-known-violations) for the policy. Each row has a test
named `KNOWN VIOLATION <ID>` that asserts the counterexample still exists and
fails when it stops existing.

Rows are grouped by the verification card that found them; each group keeps the
columns and caveats its card recorded.

## Write path (VER-1, #461)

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
| W4-COLLISION | **Medium — independently deleted pages reappear** | **PGlite:** rapid separate store calls (agents, MCP, scripts, desktop LocalDataClient) or concurrent DELETE routes. `now()` collisions are frequent at millisecond resolution in measured runs. On external Postgres an equal timestamp remains theoretical/rare here, not measured. | Trash child → independently trash parent in the same clock millisecond → restore parent restores child too. `writeTree.conformance.test.ts` runs 80 untouched-clock trials through separate store calls and 80 through concurrent HTTP DELETEs, prints hit rates, and fails if no collision reproduces. The earlier shared-transaction construction was not a production trigger. | Give each trash operation a batch ID independent of time. |
| W2-PUBLISH | **Low — avoidable work, log noise and mirror enqueueing** | Both backends, identical HTTP PUT or no-op `/updates/apply`. Search invalidation needs an AI service; mirror enqueueing needs an enabled book mirror. The holding no-op claim is only about **PageStore.upsertPage**, not the HTTP route. | Seed page → PUT identical stored snapshot (or POST a no-op Yjs delta to `/updates/apply`). Page row/xmin/updated_at and versions stay unchanged, but the route publishes a page, calls `listPages`/publishes the list, invalidates search, inserts `edit_log`, and enqueues a mirror write. `writeHttp.conformance.test.ts` uses real `startServer` wiring and spies on these effects; `projectionPersistence.test.ts`/`.pg.ts` also pin the apply route invalidation and one necessary table-format mirror rewrite followed by zero page-file rewrites. Enqueueing does not claim a guaranteed changed file. | Carry a no-op signal to side-effect wiring, or narrow the no-effect contract. |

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

## Mirror (VER-2, #458)

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|
| M1 | DB wins on import | `upsert(R) → read R/base → upsert(W with same stamp) → external editor writes an R-based edit → import.update`: W is replaced without a copy. Equal stamps alone are not a defect; the file/editor must still hold R and subsequently write R-based content back. A sync daemon reapplying divergent R-based content or M3-drain can provide that stale-file state. | `mirrorReachability.conformance.test.ts`: unforced PGlite API loop, at most 400 rounds, a reachability probe that does not gate CI (a run with no natural collision warns and passes; the reviewer measured 6 hits in 400 rounds locally, CI measured 0 in 400); file serialization/import and durable reload. SQL-forced cases in `mirror.conformance.test.ts` are only guard examples. PostgreSQL older transaction-start stamps are plausible from code reading, unexecuted. | Use an atomic revision comparison covering every writer; the model only proves its bounded atomic abstraction. |
| M3-theoretical | Committed write reaches mirror after crash | Forced equal row/index stamps + crash before durable enqueue → boot skips stale file. A natural route requires a same-millisecond double write and crash within milliseconds. | `mirror.conformance.test.ts`: direct SQL forces stamps; `persistState` is patched for the enqueue-before-persist cut; lifecycle teardown emulates other cuts. This is a theoretical crash route, not an observed process crash. | Reconcile by revision/content or make enqueue durable with commit. |
| M3-drain | A flush retains a write enqueued while its previous write is in flight | `enqueue R → flush reads R [gate] → commit W → enqueue W → resume R file write → pending.delete(id)`. W's re-enqueue is discarded; file remains R after debounce and another flush, without a crash. | `mirrorReachability.conformance.test.ts`: real BookMirror with gated getPage; natural different stamps and separately SQL-forced equal stamps; fresh store/mirror reload. Reconcile repairs different stamps only. The equal-stamp variant is a feeder state for M1 if an external actor writes R-based content back. | Track pending generations or only clear the entry consumed by the write. |

## Collaboration durability (VER-3, #459)

Audited at `af72550c`. See [the verification policy](README.md#35-known-violations).
A green `KNOWN VIOLATION` test pins a mechanism, not its prevalence or an assurance
level. Model-shortest traces are minimal only in their hand-written abstraction;
implementation witnesses are not globally minimal. C3 concerns **ingested** ops:
`POST /api/pages/:id/updates` returns 204 without awaiting the persister ingest,
and production describes that channel as a lossy nudge, not a durability ack.

| ID | Mechanism and trace | Reachable today? | Evidence and limits | Decision needed |
|---|---|---|---|---|
| C6 | Checkpoint begins → outer transaction holds PGlite mutex → snapshot fence waits for owning-store work needing that mutex. | **Latent, default off.** Requires `OPENBOOK_SERVER_PERSIST` / `opts.serverPersist`, PGlite, and an `Idempotency-Key` on a snapshot `PUT /api/pages/:id` or existing-page `POST /api/pages`. No shipped client sends that header. A debounce checkpoint or overlapping seed must be in flight; the TTL variant instead requires another expired dirty page during merge finalization. | `collabDeadlock.conformance.test.ts`: real PGlite, exact blocked-task labels, 100 ms settle window. The TTL variant is **one deterministic self-deadlock**, with the other page's `touched = 0` forced by seeding at clock zero. `collab-deadlock.ts` is a hand-written, unbound abstraction (shortest 3 steps); real-code schedules are the implementation evidence. | Choose transaction/fence ordering and transaction-aware checkpoint/load ownership. |
| C5-JSON-LEGACY | A revision-less stale JSON write can remove content it never read. The server applies it to the stored Y.Doc, bumps the revision, and live holders adopt the deletion visibly. Changed table/canvas subtrees are replaced wholesale: unconfirmed concurrent edits inside that subtree can be lost even for a revision-aware caller; outside edits survive. | Default compatibility mode. Shipped read/modify/write callers now send expectedRev and retry intent. Strict revision mode closes revision-less stale omission, not the special-subtree limitation. | `pageRevision.test.ts` stale JSON reload + live Y.Doc adoption; `pageContent.test.ts` table subtree loss with outside-edit control. | Require revisions for legacy JSON writes after mixed-version rollout; richer table/canvas intent would avoid replacing the changed subtree. |
| C5-EDITORJS-LEGACY | An EditorJS-only restore/import leaves no binary history. A pre-upgrade client with no revision can later replace it with a pre-replacement binary capture, as on main. | Requires both an EditorJS-only replacement and a revision-less stale client. Revision-aware clients are refused by contentEpoch; strict mode also refuses the old client. | `pageRevision.test.ts` persisted-only reload, strict and revision-aware refusal controls; main fixture generator reproduces old capture winning. | Finish client rollout or enable strict revision mode. |
| C5-EDITORJS-WRITE | A revision-less EditorJS-only ordinary PUT replaces a binary page. The old binary is captured in version history even inside the coalesce window, contentEpoch advances, and live editors adopt or retain unsaved typing behind a conflict. | Old pre-upgrade EditorJS writers; strict mode refuses. Upgraded existing-page writers send expectedRev. | `pageRevision.test.ts` replacement, strict refusal and exact history restore; `BlockPageDocument.test.tsx` clean adoption/unsaved conflict. Main control shows the same overwrite and no exact pre-replacement version when coalescing suppresses it. | Finish client rollout or enable strict mode. |
| C5-SEED-CONFLICT | Two clients type on foreign JSON seed histories: the losing client retains its typing locally, stops automatic saves and shows a conflict requiring explicit recovery. | Mixed old/new builds, different JSON bases/epochs, or a codec that fails deterministic seeding. A changed EditorJS-only page also fences a pending first binary checkpoint; the tool write survives, while the editor retains typing for explicit recovery. Same page/contentEpoch/JSON seeds in current builds are byte-identical and union normally. | `pageRevision.test.ts` both forced overlapping orders; `BlockPageDocument.test.tsx` seed-only adoption vs retained typing; `jsonSeed.test.ts` main control loses one writer without relay or duplicates blocks with relay. | Export local JSON or explicitly reload the server version; leave/close is guarded. No automatic rebase in Card R. |
| C5-ERASED-COLLISION | Two unrelated histories that collide on a client id where the colliding range is erased on at least one side cannot be told apart structurally and are unioned. Retained contradictory payloads/parents are refused. | The structural predicate is the sole fence only without expectedRev: old bundles and marker-only internal callers. Epoch-aware clients are refused before comparison. The production cached persister now carries its loaded revision; direct saveServerDoc callers omitting it remain unfenced. | `pageRevisionRound3.ts`: erased collision, protected preimage, epoch refusal, fully deleted history and heavy GC corpus. No-expectedRev additions without retained matching overlap capture a protected preimage. | Finish rollout; additional persistent lineage evidence is deferred. Preimages are protected for 45 seconds, then ordinary keep-50 applies. |
| C5-OLD-REPLACEMENT | An online old tab merges an independent restore/import history into its old document and re-PUTs both sets of blocks. | Pre-upgrade tabs; main has the same doubling. Strict mode refuses the old PUT (the old tab retries); ends after those tabs are closed/upgraded. | `BlockPageDocument.test.tsx`: extracted main real client/store and head, restore/import, persisted reload. Reintroduced retired lineage captures the clean replacement as a protected preimage (`pageRevisionRound3.ts`). | Finish rollout before enabling strict mode. Recovery is guaranteed against pruning for 45 seconds, then keep-50 applies. |
| C5-OLD-JSON-SEEDS | Random old and deterministic new seeds of one JSON-only page can double blocks: new saves first without relay, either order with relay. | Mixed pre-upgrade/current tabs during the initial save window. Main doubles in both orders, with or without relay. | `BlockPageDocument.test.tsx`: four orders each on extracted main and head, real saver and reload. Head old-first without relay keeps one block; other three orders double. Strict mode refuses the old client's PUT. | Finish rollout; deterministic current/current seeds avoid this window. |
| C5-APPLY-FOREIGN | `/updates/apply` accepts a full unrelated binary and stores both histories, as main already does for binary pages; materialising JSON pages makes it reachable there too. | No base token in this endpoint. A full unrelated history is byte-identical to a legitimate first insertion from an empty base racing another first insertion. | `pageRevisionRound3.ts`: extracted main/head real-store reload, two blocks, byte-identical empty-base delta. Shipped `saveStoredPageUpdate` (AI/stored edits, meeting sessions) sends deltas; generic SDK accepts arbitrary bytes. | Add an explicit base revision/history token to distinguish these requests; do not reject legitimate empty-base deltas structurally. |
| C5-PERSIST-BEFORE-LOAD | The exported usePagePersistence hook can save before onLoad resolves and send no expectedRev, taking compatibility behavior. | No shipped caller currently uses this hook. A consumer saving before loading can overwrite unseen JSON or foreign content. | `DataProvider.tsx`: revision starts undefined and is set by onLoad/onSave; the current editor uses ConnectedPageDocument instead. | Require load completion in future consumers or change the hook API. |
| C5-BINARY-LEGACY | A revision-less old binary client can replace foreign-history content; shared-history captures union without fencing upgraded peers. The exact foreign-replacement preimage is captured and protected from pruning for 45 seconds; the epoch advances. Follow-up shared-history saves coalesce normally. | Default compatibility only; expectedRev/revisionAware clients union or conflict, strict mode refuses. Old clients retry HTTP refusals, so strict rollout requires upgraded clients. | `pageRevision.review.test.ts` replacement, exact history and restore; `pageRevision.test.ts` mixed seeds in both forced orders. | Finish client rollout, then enable strict mode. |
| C5-JSON-MOVE | Concurrent typing inside a subtree moved by a JSON edit can be lost through clone/delete, exactly as client moveBlock. Unchanged siblings retain their Yjs identity. | A genuine position/parent move, not deletion or insertion elsewhere. A CAS retry that has observed the typing retains it. | `pageRevision.review.test.ts` / `pageRevision.pg.ts`: both forced orders, client move parity, persisted reload; keyed corpus protects unaffected blocks. | Shared logical move identity is outside this card. |
| C3-frozen | Ingest → checkpoint → stale snapshot write pauses inside fence → maintenance drops clean but frozen canonical entry → finalizer finds no union → reload lacks ingested op. | **Opt-in only.** Requires server persister and an overlapping snapshot PUT plus another page's ingest. LRU needs capacity pressure (production fixed at **256**, test bound **1**). TTL needs target idle beyond the production **5-minute TTL** while the write is paused, then another page's ingest triggers the lazy sweep. No idempotency header is required. | `collabPersist.conformance.test.ts`: separate concurrent LRU and TTL variants; TTL advances a controlled clock past expiry during the write. Both `isClean` drop paths lack a frozen check. Cold-page writes are excluded from this test and characterised below. | Decide whether maintenance must retain frozen entries until finalization. |
| C3-rollback | Ingest → overwrite fence drops canonical doc → outer transaction fails → database rolls back but memory does not → reload lacks pending op. | **Latent, default off.** Requires persister, an `Idempotency-Key` (no shipped client sends it), and a commit-time or response-capture SQL failure after the version-restore route (`POST /api/pages/:id/versions/:vid/restore`) finalizes its fence. A still-open client can re-save; terminal loss requires no such recovery. | `collabDeadlock.conformance.test.ts` injects failure in the callback **where production only returns a value**. It demonstrates rollback asymmetry, not a reproduced production transaction-completion failure or an ordinary reachable route branch. Real PGlite and fresh reload. | Coordinate finalization with commit/rollback if this latent combination is to be supported. |

Accepted behavior and open policy decisions (ordinary characterization tests,
**not defect claims**):

| ID | Behavior / trace | Reachable today? | Evidence | Decision needed |
|---|---|---|---|---|
| C3-shutdown (replaces C3-close) | Ingest → `flushAll()` checkpoint fails → failure logged, dirty cache retained → shutdown exits → reload lacks ingested op. | **Opt-in only.** Persister enabled, dirty cache at shutdown, storage write failure, and no client recovery. Production `server.ts` explicitly accepts best-effort flush failure and continues shutdown. `ServerAuthoritativePersister.close()` has no production caller. | Ordinary `C3 policy characterisation` test calls **`flushAll()`**, verifies its log and retained live entry, then simulates process exit by reloading durable state alone. `close()` is used only for test cleanup. Model's `shutdown.exit` is process-memory loss, not a method call. | **Retry or block shutdown?** Current best-effort behavior is documented. |

C4 passes its finite model predicates, with mutation probes and selected real-code
schedules. This does not establish unbounded correctness or PostgreSQL MVCC
behavior. The dirty-drop C3 mutation now runs against a reduced **passing**
baseline excluding shutdown and snapshot writers; its shortest failure is
`ingest → evict/TTL`, so existing C3 failures cannot make that probe vacuous.

## Convergence (VER-4, #463)

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|
| C1-ID-STABILITY | References across an unseen identity repair | A(10)/B(20) move `a`; C resolves B as `~k.0`. B moves again before receiving C: its new insertion gets another alias and `~k.0` disappears. Alternatively D(5) receives only B's move and moves `a`: after merge, `a` names B's lineage instead of A's. | Both `KNOWN VIOLATION C1-ID-STABILITY` tests in `blockMoveIdStability.conformance.test.ts`. Content remains visible; stored references can dangle or retarget. | Carry stable lineage through moves made by peers that have not seen repair; mixed-version handling remains open. No claim of stability before repair delivery. |
| C1-ID-HOLDER-UNDO | Original-ID references can retarget during online undo | C moves T; synchronize; A moves T; synchronize; C undoes. A’s still-live copy becomes aliased and C’s resurrected copy takes T in three of six client-ID orderings. Exactly one original-ID holder remains on every replica and after reload. | `KNOWN VIOLATION C1-ID-HOLDER-UNDO online undo can replace the original-ID holder` in `blockMoveRound5.test.ts`. | Accepted round-six follow-up: no additional lineage metadata or writes added. |
| C1-MOVE-RESURRECT | C1 delete intent (replicas still converge) | `A.removeBlock(a)` concurrently with `B.moveBlock(a)` or indent of `a`, then exchange: the cloned `a` survives and the delete is lost. Two local ops plus one delivery expose it; four events complete delivery. | `moveConflicts.conformance.test.ts`; same-target delete/text remains deleted. Concurrent typing lost during `moveBlocks` is separately labelled an **accepted tradeoff**, as documented in `model.ts`, not a new defect. | Decide delete-versus-clone semantics. No fix here. |

Test basenames above live beside the UI block editor or server persister. These are
bounded characterisations, not claims about all transports or all downstream UI
behaviour. Transport triggers are represented by delayed full-state exchange; the
HTTP polling implementation itself is not run. The React key binding is asserted
against the actual rendering source; the tests do not mount React. JSON-only reload
(`update: ''`) is explicitly outside the reload claim: fresh Y.Doc binary application
and matching state vectors prevent `decodeSnapshot`'s JSON fallback from masking it.

## Access control (VER-5, #462)

A11 trashed-page writes are now refused at the store boundary. This was an
ordinary VER-5 owner-decision characterization, not a registry row; its scenario
is retained as a refusal test. No unrelated registry row is removed. Open editors suspend trash retries, retain pending changes, resume after restoration,
and flush before user trash. Closed-tab recovery remains outside this fix (see
the A11 results in the verification README).

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|
| A7-DB-ORACLE | A7 existence hiding | Claimed instance, restricted host with database; guest GET existing database → 404 `page not found`, guest GET missing database → 404 `database not found`. | `accessEnumeration.conformance.test.ts`, `KNOWN VIOLATION A7-DB-ORACLE`; `access.ts:requireDbAccess` | All 43 differing pairs (34 database, 9 comment/suggestion) are pinned in `access-oracle-pairs.json`. Decide uniform denial envelopes; then turn reproduction into a guard. |
| A7-MANAGED | Secondary managed-page gate | Managed-page predicate true; owner PUT → 403, POST valid empty Yjs update to `/updates` → 204. | `accessTrash.conformance.test.ts`, `KNOWN VIOLATION A7-MANAGED`; `app.ts` `/updates` | Decide relay policy for managed usage pages; admission only; non-durable unless the server persister is on. Usage figures live in row properties and are unaffected. The relay route’s “Persists NOTHING” comment is stale when the persister is enabled; durable block-document replacement is not claimed here. |

## Lean proofs (VER-6, #460)

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|

| M1 (Lean model only) | Timestamp guard permits an import to overwrite a version it was not based on. | `beginImport(baseVersion=0, stamp=0) → commitWrite(version=1, stamp=0) → finishImport(receipt=(0,1))`; three actions, with writer commit between import start and finish. | `verification/lean/OpenBook/MirrorGuard.lean:timestamp_counterexample`; executable test `KNOWN VIOLATION M1 equal timestamp model` in `verification/lean/Main.lean`. This proves the abstract guard counterexample, **not** a concurrent reproduction against Postgres/PGlite. | Decide on an atomic monotonic-version guard; VER-2 must establish real-code conformance. An equal timestamp does not imply an unchanged version. |

The M1 entry is a confirmed mathematical counterexample to the modeled guard.
It does not claim a new L2/L3 result or a confirmed production execution.

## Fixed with a deliberate residual

| ID | Fixed invariant | Residual and exceptions | Evidence |
|---|---|---|---|
| C1-MOVE | Move copies retain complete subtrees and receive distinct projected IDs, stabilized by compact persisted insertion-ID alias batches. Every ID-addressed operation targets one copy; replicas and reloads agree after identity updates are delivered. Every nonempty ID family has exactly one original-ID holder, including all-aliased survivors and re-conflicts; retired aliases remain resolvable. Online moves and undo/redo carry aliases in bounded live `_a` fields. | Both copies are visible by design; users delete the unwanted copy. Deliberate concurrent creation retains its existing contracts: TBL-8 deterministic constituent cells (`tableSpans.test.ts`) and meeting-summary singleton selection/export (`meetingSummaryBlocks.test.ts`). These are not move-copy suppression. Table creation includes legacy unmarked deterministic `:split:`/`:row:`/`:col:` cells in the same physical row; moved deterministic cells explicitly opt out. C1-ID-STABILITY and C1-ID-HOLDER-UNDO remain separate known limits. Fallback without the movers is bounded to one batch per observer per conflict cohort (eight observers tested locally; independent review: 32 observers, 32 batches, +1,564 B); batches are not compacted. Repair is default-off; only mounted writable editors with resolved app permission opt in; Present and History never acquire a writer lease. Stale plans are recomputed after undo alias restoration. The duplicate-move hint is a follow-up, not built. | Original six-schedule races and 138/864 matrix converted without reducing bounds; mutation histograms retained; two/three-peer races, offline edits, single writer at 2/4/8 replicas and bounded fallback, raw content coverage, 3,000-seed client/server corpus, 1,800 online runs across all six client-ID orderings, reload and undo tests; real relay typing, mounted focus/caret, pure server reads, unchanged saver suites, and a committed 6,000-seed main/head loss differential. |

Round-six independent-review informational observations (not promoted to fixed invariants): two synthetic void cells under duplicated rows shared a projected ID in 2/12,000 seeds; an original-ID holder was a pre-existing hidden orphan cell while the visible copy carried an alias in 2/12,000 seeds.


### Card R round-two residuals

| Finding | Exact remaining behavior | Executable evidence | Boundary |
| --- | --- | --- | --- |
| W6-COLD-LEGACY | A revision-less, history-less empty capture overwrites a checkpoint after cache eviction. The exact checkpoint is recoverable from version history. | `collabPersist.conformance.test.ts`, original cold-page capacity/order and persisted reload, then history restore. | Foreign legacy compatibility only; revision-aware trace remains refused and retained. |
| M6-DIRTY-EVICTION | In default-off server persistence, a foreign import wins before a dirty checkpoint in 2 of 3 explored schedules. The refused checkpoint is evicted; if the originating editor has departed, its uncheckpointed typing is in neither the page nor history. | `mirrorCollab.conformance.test.ts`, `KNOWN VIOLATION M6-DIRTY-EVICTION`, persisted reopen. | Import survives, no retry storm. A still-live upgraded editor retains local changes behind conflict recovery. |
| C5-METADATA-CAS | A metadata-only revision bump makes an otherwise-current JSON content CAS fail. | `pageRevisionRound2.ts`, `KNOWN VIOLATION C5-METADATA-CAS`; reread/reapply retains rename and content on reload. | Whole-page CAS includes name/properties. Relaxing it without field-level base information could undo metadata. Shipped callers retry boundedly. |
| C5-CONFLICT-NAV | Library switch and load retry can unmount a conflicted document without asking; deletePage can trash before the navigation guard asks. | `LibraryProvider.selectLibrary`, load retry remount, `NavigationProvider.deletePage` (source audit). | Explicitly not closed in this round. Pane navigation and browser/native close guards remain covered; export local changes before these three actions. |
