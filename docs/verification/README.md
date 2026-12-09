# Formal verification for OpenBook

Status: design plus first round of results, 2026-12-06. Scope set by the owner: **concurrency and storage
integrity** first — collaboration convergence, the write path and book mirror,
and access control. The ledger is out of scope for this round.

This document says what we claim, how each claim is checked, and what is
trusted without proof. The first slices land alongside it; the rest are cut as
cards in [§7](#7-cards).

---

## 1. What "verified" means here

OpenBook is ~1,000 TypeScript files over Postgres/PGlite, Yjs and a filesystem.
Nobody is going to prove that code correct line by line, and a proof about a
model that has drifted from the code is worth nothing. So every claim is held
by a chain with four links, and a claim is only as strong as its weakest one:

| Link | Question it answers | Instrument |
|------|---------------------|------------|
| **Spec** | What exactly must hold? | A named invariant in the catalogue (§4) |
| **Model** | Is the *design* right, under every interleaving? | A transition system, exhaustively explored at small bounds |
| **Proof** | Is the design right at *every* size, not just the bounds? | A machine-checked inductive proof (Lean 4) |
| **Conformance** | Does the *code* behave like the model? | The real implementation driven through the model's traces and through every schedule of its own yield points |

Each invariant in the catalogue carries an assurance level, so nobody has to
guess how much weight a green check can bear:

- **L0 stated** — written down, with an ID. Not checked.
- **L1 tested** — example tests exist (where most of the repo is today).
- **L2 model-checked** — holds in every reachable state of a model at stated bounds.
- **L3 conformant** — L2, and the implementation is bound to the model (§3.3).
- **L4 proved** — L3, and the model's invariant is proved for unbounded instances.

A level is claimed only when the gate that enforces it runs in CI.

### Why small bounds are enough to find bugs

Concurrency defects almost always need few actors and few steps: two writers,
one crash, one retry. Exhaustive search at those bounds finds them, with the
shortest possible counterexample. What exhaustive search cannot do is promise
that nothing new appears at a larger size; that is the proof link's job, and it
is spent only where an unbounded claim matters (number of writers, number of
retries, length of an ACL).

---

## 2. What is trusted

Stated so that nobody mistakes it for covered ground:

- **Yjs.** Its CRDT merge is assumed commutative, associative and idempotent.
  We verify what OpenBook builds on it (projections, persistence, undo), using
  the real library, not a model of it.
- **Postgres and PGlite.** READ COMMITTED semantics and row locks are modelled,
  not verified. PGlite is modelled as fully serialised by its process mutex.
- **The filesystem.** `rename` is atomic; `link` is create-or-fail.
- **Clocks are not trusted.** PGlite's `now()` has millisecond resolution, so two
  writes routinely share a stamp; Postgres stamps a transaction at its start,
  not its commit. Any invariant that leans on timestamps being distinct or
  ordered must say so, and two first-round findings (M1, W4) come from exactly
  that assumption.
- **The abstraction itself.** Models drop detail on purpose. §3.3 is the
  defence; it is strong for control flow and weak for data shapes, which stay
  with ordinary tests.
- **Lean's kernel**, and the three standard axioms (`propext`, `Quot.sound`,
  `Classical.choice`). `sorryAx` and any project axiom fail the build.

---

## 3. The instruments

### 3.1 Models and exhaustive exploration — `@book.dev/verify`

`packages/verify` is a private, dependency-free workspace package.

`explore(model)` is an explicit-state model checker. A model is plain
TypeScript: initial states plus a `next` function returning every enabled
transition. The search is breadth-first, so a reported counterexample is a
shortest one. It checks state invariants, transition invariants, and deadlock
(a successor-free state that the model does not declare terminal). If the
state fuse trips, the result is marked incomplete and `assertHolds` refuses it:
a truncated search never reads as a pass.

Models are written in TypeScript rather than TLA+ or Quint for one reason:
**a model can call the production function it abstracts around.** The access
model calls the real `authorize`; the mirror model calls the real conflict
decision once that is extracted as a pure function. Where that is possible the
model and the code cannot drift, because they share the code.

### 3.2 Schedule exploration of real code

`exploreSchedules(scenario)` runs the actual implementation under every
interleaving of a few concurrent tasks. Tasks yield at `pause(label)` points,
normally injected by wrapping a dependency (the `Db` handle, a timer, the
store), so production code is not edited. It re-runs the scenario once per
schedule and backtracks depth-first. A released task that neither yields nor
finishes is treated as blocked; all-blocked is reported as a deadlock with the
schedule that produced it.

Blocking is inferred from a settle timeout, so a slow step can be misread as
blocked. A test that reports a deadlock must therefore assert which task
blocked and after which pause, and use a settle time with real headroom for
database-backed scenarios. On PGlite, whose process mutex serialises whole
transactions, schedule exploration reduces to the serial orders of those
transactions; it is informative there only for code that awaits outside one.

This is the instrument for PGlite-side and in-process races (the collaboration
persister, the save election, the idempotency wrapper). For races that only
exist under Postgres MVCC, the existing barrier harness
(`packages/server/src/testUtils/concurrency.ts`, `*.pg.ts`) stays the tool, and
model counterexamples are the source of its scenarios.

### 3.3 Conformance: binding code to model

A model earns L3 by at least one of these, in order of preference:

1. **Shared kernel.** The decision logic is a pure function used by both the
   implementation and the model.
2. **Trace replay.** Every trace of the model up to the stated bounds (or every
   edge of its state graph) is replayed against the real implementation, and
   the implementation's observable state is compared with the model's after
   each step.
3. **Schedule exploration.** The real code is run under all schedules and
   checked against the same invariant predicates the model uses.

Two rules carried over from earlier epics apply to every conformance test:

- A race named in a spec or found by a model is reproduced **concurrently**,
  never as a sequential approximation.
- Any convergence or durability claim includes a **reload leg**: a fresh
  replica or store built only from persisted state must agree with the live
  ones.

### 3.4 Proofs — Lean 4

Lean is used for claims that must hold at every size. Each proved protocol has:

- the transition system (state, actions, step relation), small enough to read
  against its TypeScript twin;
- an inductive invariant `Inv` with `Init → Inv`, `Inv ∧ Step → Inv'`, and
  `Inv → Safety`;
- a **model-agreement check**: Lean enumerates the reachable states at the same
  bounds as the TypeScript model and the two state counts and digests must
  match (`ExploreResult.stateSetDigest`). This is what stops the Lean model and
  the TypeScript model from quietly becoming two different protocols.

Lean with no Mathlib dependency, toolchain pinned in `verification/lean/lean-toolchain`.
Proofs are checked in CI by a dedicated job; a local toolchain is optional.

### 3.5 Known violations

Verification will find defects; several are already suspected (§4). A defect
found here is not fixed in the PR that finds it. It is recorded:

- as a test that **asserts the counterexample exists** (`assertViolates`, or a
  reproduction against real code that asserts the wrong outcome), named with
  its catalogue ID;
- with a row in `docs/verification/known-violations.md`: ID, shortest trace,
  affected code, and the decision needed.

A registry row states the backend, the configuration it needs (several findings
need a default-off flag), the concrete production trigger, and a severity. A
finding whose reproduction forces state that production cannot reach is
labelled theoretical, and documented, accepted behaviour is recorded as a
characterisation test and an owner decision, not as a violation.

A probabilistic outcome never gates CI. A probe that depends on timing (for
example two writes landing in one millisecond) reports loudly when it does not
hit and asserts the consequence when it does.

That test is green because of a defect, so it must never be mistaken for a
guard: its name starts with `KNOWN VIOLATION`, and it fails loudly when the
defect disappears, telling the fixer to delete the row and flip the test into
an ordinary invariant check. The registry is the single list an owner reads.

---

## 4. Invariant catalogue

Status column: the level held **today**, before this work. "Suspected" marks a
violation hypothesised from reading the code; none is confirmed until a card
produces a reproduction. File references are entry points, not contracts —
read the code before relying on them.

### 4.1 Write path (`W`)

| ID | Invariant | Today | Target | Notes |
|----|-----------|-------|--------|-------|
| W1 | A content save never changes a page's parent or position. | L1 | L3 | `upsertPageTx` writes `parent_id` on insert only. |
| W2 | A no-op save writes nothing: no version row, no `updated_at` change, no publish. | L1 | L3 | |
| W3 | Page moves preserve a forest. | L3 bounded move schedules | L4 | Moving-row UPDATE locks conflict with destination-ancestor KEY SHARE locks; fresh statements re-lock the parent/database ancestor chain until stable before the cycle decision. Two/three-page and forced four/five-page human/token schedules, persisted reloads and pinned-source differentials are gated. Owner import can still create legacy cycles; reads/trash terminate and moving a member to root repairs them. |
| W4 | Restore brings back exactly the set of pages trashed together, and trash then restore is the identity on the tree. | L1 | L4 | Keyed on per-operation UUIDs plus their trash stamp (including rollback/roll-forward); independent descendant restore is refused (W4-GAP fixed, 1,993 states / 7,876 transitions). Equal-stamp isolation: 125 states / 376 transitions, complete; timestamp-membership mutation retains the original trace. Legacy migration preserves connected equal-stamp groups. |
| W5 | Idempotency: for one `(scope, key)`, the effect happens at most once; a same-fingerprint retry returns the stored response and causes no write, publish or version; a different fingerprint is rejected; a failed attempt consumes no key. | L1 (PGlite only) | L4 | Concurrent same-key path is untested on real Postgres. |
| W6 | Stale JSON bases are refused; compatible binary captures union under the row lock. Every page returns a server revision. | L2 + reproduction | L3 | Card R: expectedRev CAS, contentEpoch replacement fence, database revision trigger; legacy compatibility limits are C5-JSON-LEGACY and C5-EDITORJS-LEGACY. |
| W7 | Version restore is never destructive: the pre-restore state is always recoverable. | L1 | L3 | |
| W8 | On Postgres, concurrent writers to one page cannot mis-stamp mtimes/authors or drop or duplicate a version capture. | L0, suspected | L3 | Prior state is read without `FOR UPDATE` in several paths. |

### 4.2 Book mirror (`M`)

| ID | Invariant | Today | Target | Notes |
|----|-----------|-------|--------|-------|
| M1 | **DB wins.** An import never overwrites a committed database write that the imported file was not based on. | L1 sequential, suspected | L4 | The guard compares `updated_at` timestamps. Equal-millisecond writes, and Postgres stamping at transaction start, both look able to defeat it. Paths that do not bump `updated_at` are a second route. |
| M2 | One external divergence yields at most one conflict copy per (page, content). | L1 | L3 | Guards against the conflict-copy storm (OB-241). |
| M3 | No committed write is missing from the mirror after any crash and reboot. | L1 drain races and selected crash cuts; partial | L3 | M3-drain fixed: identity-tagged enqueues survive in-flight writes; transient failures stay pending and retry. Accepted work drains on successful shutdown I/O; failed final attempts rely on best-effort journal replay. Equal-stamp crash before durable enqueue remains M3-theoretical; a failed final attempt plus failed journal persistence can leave M3-SHUTDOWN-DEFER. |
| M4 | The mirror never reacts to its own writes, and a converged workspace performs zero disk writes. | L1 | L2 | |
| M5 | `bookHtmlToPage(pageToBookHtml(p)) = p` for every page, including hostile text. | L1 examples | L3 | Suspected gap: `<!--` is not escaped in the JSON island. |
| M6 | An external edit imported while a live collaboration document exists is not silently dropped. | L0, suspected | L3 | Both binary and JSON imports survive checkpoint races; foreign checkpoints are refused and their obsolete cache is dropped. Editors retain unsaved typing behind conflict recovery. |

### 4.3 Collaboration (`C`)

| ID | Invariant | Today | Target | Notes |
|----|-----------|-------|--------|-------|
| C1 | **Convergence.** Replicas that have applied the same set of updates have equal projections (block JSON, canvas scene), in any delivery order. | L3 bounded schedules for the live block tree | L3 | Every move copy remains visible with its own content. Identity collisions receive deterministic persisted IDs; no move copy is suppressed. Tested concurrent-creation contracts remain explicit exceptions. Delete/move remains open. Table/canvas server projection gaps are fixed by the shared SDK document projector, with canonical (key-sorted) differential and persisted reload coverage. Yjs is trusted. |
| C2 | **Reload equivalence.** A replica built only from persisted state equals the live replicas. | L1 partial | L3 | |
| C3 | **Durability (server persister).** Every update ingested by the server persister is in durable state or held by a dirty in-memory document; eviction, TTL and shutdown never drop a dirty document. | L1 | L4 | Opt-in only; `/updates` returns before ingest completes. Best-effort shutdown is a policy exception under review. |
| C4 | **Fence.** Within a snapshot-write fence the snapshot upsert is the last durable write; a checkpoint never resurrects a deleted page; one writer cannot clear another's freeze. | L1 | L4 | |
| C5 | **Durability (client save election).** Every edit is durable or held by a live client that will save it. | L2 + targeted server races; partial | L2 + reproduction | Binary departure captures union in both orders, JSON intent retries, and revision-ordered events close the four original C5 traces. Foreign histories stop visibly; legacy JSON and special-subtree replacement retain named limits. |
| C6 | No deadlock among the snapshot fence, an in-flight checkpoint, and an enclosing idempotent transaction on PGlite. | L0, suspected | L3 | Latent today: needs the server persister on and an `Idempotency-Key`, which the SDK does not send yet. |
| C7 | Canvas undo/redo across replicas: every scene after every transaction has complete, finite geometry, on live and reloaded replicas. | L1 hand-enumerated | L3 | Generalise the hand-written race matrices to generated schedules. |
| C8 | Order keys: `a < keyBetween(a, b) < b`, no key ends in `0`, `keysBetween` is strictly ascending. | L1 | L4 | Small pure function; a good first proof. |
| C9 | A client's view never regresses: events for one page are applied in publish order, and no event published during subscribe is lost. | L0, suspected | L2 | Stream gates are async per event; the live stream writes its initial list before subscribing. |

### 4.4 Access control (`A`)

| ID | Invariant | Today | Target | Notes |
|----|-----------|-------|--------|-------|
| A1 | `canWrite` implies `canRead`, for every input. | L1 | L4 | |
| A2 | Deny by default: no rule matching means no access. | L1 | L4 | |
| A3 | On a claimed instance a guest never writes. | L1 | L4 | |
| A4 | Dormant roster rows grant nothing; email grants match only the pinned authority. | L1 | L4 | |
| A5 | **ACL locality.** Adding or removing an entry for one subject never changes the decision for a different principal. | L0 | L4 | ACLs are unbounded lists, so this is a proof obligation, not an enumeration. |
| A6 | The hand-written mirrors of the decision ladder (`blanketRead`, `listingPrivileged`, `resolveEffectiveRole`, the UI gates) agree with `authorize` on every input. | L0 | L3 | One drift has already been fixed by hand. |
| A7 | **Route inventory.** Every registered route declares its gate, and the declared gate is the observed behaviour. | L1 inventory + selected handler tests | L3 | Every unsafe route admitted by a write PAT has a declared decision exercised against a real handler. A7-DIRECT gates affected sets for trash/restore and row ordering, plus review-item resolution/deletion; token authorship is unavailable, so withdrawal is gated too. DB oracle and managed-page findings remain open. |
| A8 | An agent token never reaches sharing, policy or admin routes. | L1, weak | L3 | The existing test's helper appears to send every listed request as a GET. |
| A9 | Unlisted pages never appear in any enumeration for an unprivileged caller. | L1 | L3 | |
| A10 | Revocation is immediate, including on streams that are already open. | L1 real-handler races | L2 + reproduction | PAT streams recheck durable credentials per event; local revoke closes eagerly, remote idle streams poll within one second. Expiry and scope changes close streams. |
| A11 | Trash grants no additional access; a trashed page refuses content, metadata, review-item, sharing, asset and hosted-database writes until restored. | L1; bounded L3 sequential saves | L3 | Store UPSERT state predicate and parent-row locks serialize writes with trash. Trash restore and purge act only on independent roots; blocked bulk purge preserves the whole dependency set. Reads and backup restore retain their contracts; mirror import preserves divergent text in a live conflict copy. Tree model: 424 states / 1,489 transitions at three pages/depth three; all 222 edges at depth two replayed. Concurrent PGlite and CI Postgres tests cover 51 write paths; this is not an unbounded proof. |
| A12 | A subtree operation (trash, restore, purge, move) never acts on a page the caller could not act on directly. | L1 PAT trash/restore edit-policy checks; remainder open | decision | PAT trash/restore checks the affected subtree and hosted live rows under row locks; row ordering requires a direct host and every live row. PAT move preserves other siblings’ relative order unless all changed siblings are readable and direct. Moving a direct parent with suggest descendants and excluding previously trashed children remain admitted by design; bulk refusal reveals one bit without IDs. Descendant ACL checks, human sibling reorder access, and purge remain open. PGlite races pass; external-Postgres races are exercised in postgres-concurrency. |

| A13 | A form capability grants exactly one row-create or upload-staging operation, and every denial is byte-identical. | L1 | L3 | |

### 4.5 Ownership and boot (`L`)

| ID | Invariant | Today | Target | Notes |
|----|-----------|-------|--------|-------|
| L1 | At most one process owns a data directory. | L1 stress | L2 | One residual window (ER-5) is knowingly accepted; a model would bound it. |
| L2 | Two servers booting against one Postgres cannot half-apply a migration. | L0, suspected | L2 | No advisory lock around `runMigrations`. |

---

## 5. Repository layout

```
packages/verify/                  kernel + protocol models (TypeScript)
  src/explore.ts                  explicit-state model checker
  src/schedule.ts                 schedule explorer for real async code
  src/models/<protocol>.ts        one model per protocol, with its own test
packages/server/src/*.conformance.test.ts
packages/ui/src/**/__tests__/*.conformance.test.ts
                                  real code bound to a model (§3.3)
verification/lean/                Lake project: transition systems and proofs
docs/verification/README.md       this document
docs/verification/known-violations.md
```

Conformance tests live beside the code they bind, so a refactor that breaks the
binding fails in the package being refactored.

## 6. Gates

| Gate | Runs | Where |
|------|------|-------|
| Kernel and model checks (`@book.dev/verify`) | every push and PR | pre-push allowlist; CI `gate` job |
| UI conformance tests | every push and PR | already in the UI unit suite |
| Server conformance tests | every PR | a dedicated CI job listing the conformance files, because the full server suite runs only nightly |
| Postgres race reproductions | every PR | the existing `postgres-concurrency` job |
| Lean proofs, axiom audit, model agreement | every PR touching `verification/` or `packages/verify/`, and nightly | new `verification` CI job |

Budgets: the pre-push hook must stay under four minutes, so every model check
states its state count and wall time in its test, and anything over ~5 s moves
to the CI-only job.

## 7. Cards

Each card delivers: the model(s), the exhaustive check with its bounds stated,
the conformance binding, a row per invariant in a results table (level reached,
bounds, state count), and a registry row plus reproduction for every violation
found. Definition of done is a pushed branch and an open draft PR with that
evidence in the body.

| Card | Scope | Invariants |
|------|-------|------------|
| VER-0 | Kernel, this design, gate wiring. | — |
| VER-1 | Write path: idempotency ledger; tree and trash. | W1–W5, W7, W8 |
| VER-2 | Book mirror: import vs. write, crash points, round-trip. | M1–M6 |
| VER-3 | Collaboration durability: persister fence, save election, deadlock. | C3–C6 |
| VER-4 | Collaboration convergence: generated replica schedules with reload leg; order keys. | C1, C2, C7, C8 |
| VER-5 | Access control: decision laws, mirror agreement, route inventory. | A1–A11, A13 |
| VER-6 | Lean lane: project, transition-system library, CI job; first proofs. | W5, M1, A1–A5, C8 |
| VER-7 | Model agreement between Lean and TypeScript for every proved protocol. | — |
| later | Streams (C9), ownership and boot (L1, L2), the Rust sidecar supervisor and IPC parser, the export sandbox interpreter, the ledger. | |

## 8. First-round results (2026-12-06)

Six cards ran, each reviewed by an independent reviewer whose job was to
falsify the card's claims. The registry rows live with each card's PR; this is
the cross-card summary. "Default" means reachable with shipped defaults and
shipped clients.

| A11 result | Evidence | Limits |
|------------|----------|--------|
| Trashed-page writes refused | Converted VER-5 characterization; 19-route mutation sweep for owner, writer, PAT and unreadable caller; all 89 mutating inventory routes accounted for (32 refusals, 18 exercised exemptions, 39 explicitly not behaviourally exercised); 106 PGlite races with persisted-state reload; tree mutation probes retain the former write and W4-GAP behavior. Trash lists and lifecycle actions operate on independent roots; legacy hosts are migrated without changing prior trash batches. | Postgres races run in the CI Postgres job, not locally. Open content/title savers bound flush attempts and best-effort delete wait, probe trash on activity/events at most once per minute, and try once on teardown. Ancestry spans parent and database-host edges; trash/restore stamps that dependency closure and purge refuses live cascade targets. Closed-tab recovery and descendants without deletion events remain outside this bound. |

| Finding | What happens | Reachable | Card |
|---------|--------------|-----------|------|
| C1-MOVE — fixed | Concurrent move copies remain visible and independently editable/deletable. For fresh collisions, the smallest Yjs insertion ID keeps the original ID; established aliases follow their copies. Extra copies receive distinct IDs, including descendants, stabilized by compact deferred alias batches. Reads never write synchronously; one designated writable editor writes and relays the batch, with at most one fallback batch per observer per conflict cohort. Every nonempty ID family has exactly one original-ID holder, including all-aliased survivors and re-conflicts; online moves/undo preserve aliases with bounded live fields. Ordinary React keys remain logical IDs; mounted collision copies retain their nodes. No move-origin marker, rescue or hidden move history. Export keeps both copies and the viewer stays unchanged. Residual: duplicate visible by design; delete the unwanted copy. References before repair delivery retain the separately pinned C1-ID-STABILITY limit; online undo can also switch the original holder (C1-ID-HOLDER-UNDO). Present/History never acquire repair leases; app permission loading is fail-closed for repair. | 138 default / 864 large op-pair schedules in read-only and writable modes (large: 0/40 repair writes), raw content/ID coverage, reloads, 3,000 move-fuzz seeds per mode with tables (0/963 writes), two/three-peer races, 2/4/8 observers with one writer, offline fallback, real relay/focus/saver lifecycle, undo/redo; old histograms remain mutation probes | VER-4 |
| C5 — client repair plus revisioned server; partial overall | Coverage includes contiguous vectors and deletions. Live bindings keep their own debounce; departure sends immediately alongside an outstanding PUT and never chains a later request. Non-savers backstop any unconfirmed held state. 20 initial-write schedules, 35 repair schedules / five R1 orders, six three-client orders and eight model tests pass. Acceptance: 96 / 6,000 original sessions; 36 / 3,000 transport sessions (half JSON-only). Default PUTs 1,147 / 428, order repairs 5 / 13, departure duplicates 8 / 2. Large PUTs 70,945 / 39,780, order repairs 367 / 732, departure duplicates 653 / 330; hidden-payload repairs zero. No P1/P2 or unclassified/repeated P4 failures. Independent delivered commit identity identifies echoes; actual frames constrain hidden payloads. Oracle limits: 12 commits and 100,000 prefixes. Large ceilings: 400 / 800 order repairs, two hidden payloads, 751 / 380 departure duplicates; one duplicate per departure and one connected repair per ambiguity window. Seed-only rejection uses the existing 30 s capped backoff; user edits retain ordinary cadence. Large saver suites now run in the CI convergence job. Main-generated fixtures cover ordinary/load/rebound timing. Fixed model: 354 states / 1,012 transitions (two clients), 22,516 / 95,317 (three), recovery within 3/4 commits; it excludes stale REST writers, joins, awareness views and the transport policy, which have selected real-code tests only. | Card R closes C5-JSON/C5-OBSERVATION/C5-DEPART-ORDER/C5-DEPART-PEER for revision-aware writers and compatible binary histories. Revision model: 3,203 states / 6,690 transitions; replacement mutation fails Rmerge. Real PGlite: 300 sessions / 600 forced orders, zero union losses; the former 590 replacement-loss estimate was not an executed replacement control and is withdrawn. Keyed JSON: 256 sessions / 512 orders; projection: 100 / 200; zero losses. Narrow residuals: C5-JSON-LEGACY, C5-EDITORJS-LEGACY, C5-EDITORJS-WRITE, C5-BINARY-LEGACY, C5-SEED-CONFLICT, C5-JSON-MOVE, C5-ERASED-COLLISION, C5-ERASED-TYPING, C5-BOUNDARY-WINDOW, C5-RESTORE-FALLBACK, C5-RESTORE-SUBTREE, C5-OLD-JSON-SEEDS, C5-APPLY-FOREIGN and C5-PERSIST-BEFORE-LOAD. Retained struct identity is compared; 300 heavy-deletion/GC sessions make 4,800 saves with no false foreign refusal. Cached persister checkpoints carry their loaded revision. See [Card R evidence](page-revision.md). Non-saver departure with peer state younger than eight seconds is deliberately exempt from P1. Transport residual: exact 0 default / 61 large, also capped at 80. Tab close inside debounce, legacy JSON replacements after all clients leave, permanently rejected writes and arbitrary schedules remain outside the guarantee. Awareness deletion evidence could shrink the hidden-payload class; not built here. | VER-3 |
| A10 (fixed) | PAT streams close on revocation/expiry/scope change; durable per-event checks cover revocation through another store. Page/live handlers tested in both concurrent revoke/publish orders with other-principal controls and persisted-state reload. | Local close before revoke returns; remote idle close within one second, no later-produced content delivery | VER-5 |
| A7-DIRECT (fixed) | PAT trash/restore and row ordering check every affected page atomically; suggest-mode PATs cannot resolve/delete review items, including their own items (no token ID). Human/direct-mode controls, concurrent mode/reparent races and persisted-state reload pass. | Scope-derived inventory checks real refusal/admission; explicit creation, review, upload and move-under exemptions remain admitted by design | VER-5 |
| W4-COLLISION — fixed | Each trash operation assigns a UUID; restore and token admission require both that batch and its stamp: distinct UUIDs isolate clock collisions, while stamp equality prevents an old server reusing stale UUIDs across rollback trash operations. Migration 0032 preserves connected equal-stamp legacy groups and separates unrelated groups. Root locking stabilizes restore membership; purge remains whole-root. | Forced equal-stamp concurrent parent/child and host/row deletes in both orders, persisted-state reload, PGlite and Postgres CI; 80-trial natural store/HTTP probes are diagnostic, never probabilistic gates. Legacy schema migration, idempotence, nested databases and cycle recovery tested on both backends. | VER-1 |
| W2-PUBLISH | A no-op save over HTTP still publishes, writes an audit row and enqueues a mirror write. | Default | VER-1 |
| M1 | An import replaces a newer database write when the two share a stamp and a stale file is written back. | Default with a book directory; rare | VER-2 |
| M3-drain — fixed | A successful attempt retires only its consumed enqueue; replacements drain in the same flight. Failures stay pending with exponential retry backoff (30 s cap; budget failures wait for the window). Failed temp-file writes refund their reservation, but completed temp writes remain charged even if rename fails; a blocked entry does not prevent later entries from being attempted. Explicit flush makes a forced pass after joining a successful timer flight; shutdown makes a final pass after joining any flight. Real mirror races force both orders for three re-enqueues, trash, purge and shutdown; file/database reload and a seeded differential importing main’s extracted drain are included. Ordinary write counts match main (50 saves: 150 writes; 10 unchanged enqueue/flush cycles: 20 writes). | Default with a book directory; PGlite locally and independent Postgres sessions in CI. Shutdown stops accepting new enqueues; failed final I/O relies on best-effort persisted journal replay. M3-theoretical and the explicitly tested M3-SHUTDOWN-DEFER residual remain open. | VER-2 |
| A7-DB-ORACLE | A missing database and an unreadable one return different 404 messages. | Default; one bit, needs a candidate id | VER-5 |
| A7-ORDER-ORACLE (admitted) | An agent token whose move order names only pages it can read is refused (403) when a readable sibling would pass a sibling it cannot read. The refusal reveals that a hidden sibling exists under that parent and roughly where it sits. Kept so a token cannot reorder around pages it cannot read; pinned by `accessReorder.conformance.test.ts`. | Write-scope agent token with write access to a page under a parent that has a sibling it cannot read | #466 |
| W3-PG — fixed | After a moved-row UPDATE lock, fresh destination-ancestry statements repeat until the locked chain is stable; stale READ COMMITTED CTE snapshots cannot authorize a cycle. Deadlock victims retry (human 3, token 8); failed cycle decisions refuse cleanly. | PGlite forced transaction orders; Postgres both orders for two/three human/token moves across plain pages, rows and row-host edges. Complete two-actor atomic-read model only: 9 states / 8 transitions; unlocked mutation: 13 / 14. It excludes waited CTE snapshots and makes no larger-actor claim. Postgres forces four/five-move stale-chain rings, mixed human/token actors and both orders; the reviewed-head mutation retains the counterexample. Committed 64-seed / 2,048-move main/head differential and persisted-state reload. | VER-1 |
| W8-CHECKPOINT | A collaboration checkpoint reverts a concurrent rename. | External Postgres with the server persister (default off) | VER-1 |
| C6 | Deadlock between an idempotent transaction and a checkpoint or base load on PGlite; every database call hangs until restart. | Latent: needs the server persister and an `Idempotency-Key`, which no shipped client sends | VER-3 |
| C1-TABLE-PROJECTION / C1-CANVAS-PROJECTION — fixed | Editor and server use the headless SDK document projector. Table JSON follows rendered row/column order and effective spans; canvas props are materialized (main crashed on every canvas in ingest/apply), making canvas pages server-processable, with the arity discriminant. Projection never writes to the canonical document. | 3,000 all-type documents / 6,000 delivery-order checks against independent current and extracted-main client serializers, 1,500 alias repairs, binary reload; 486 non-table and 378 table schedules; concurrent checkpoint tests on PGlite and CI Postgres. A cheap JSON-layout gate avoids binary work on already-correct pages; recognized old table JSON refreshes silently on first write, retaining timestamps, authors and history; no bulk migration. Main could not persist canvas via these server paths. | VER-4 / Card P |
| W8-STAMP, W8-COALESCE, A7-MANAGED, C3 variants | Cosmetic, inconsistent or latent; see the cards. | — | — |
| W6 / W6-cold — fixed | Revisions are returned; JSON CAS and binary union prevent the pinned stale overwrite, including after persister eviction. The old fake-store overwrite remains a mutation probe. | Default; both backends | Card R |

Hypotheses refuted: the unlocked read in restore does not select a stale batch;
roster and ACL removal do cut off open streams; journal persistence being
fire-and-forget does not by itself lose a write with a strictly newer stamp;
the fence invariants (C4) hold at the model's bounds.

Levels reached. Nothing is at L4. The Lean lane proves the order-key
digit-list core, the idempotency ledger with concurrent claimants (mutual
exclusion derived, at-most-once between purges), the authorization laws A1,
A3 (under stated caller assumptions) and A5 for ACLs of any length, but none of
those models is yet bound to its TypeScript twin by model agreement (VER-7).
W1, W3 (sequential), W5 and W7 are conformant at small bounds on PGlite; the
decision laws A1–A5 are checked on the full bounded domain of the real
`authorize`; the route inventory fails on any unregistered route, with 54
routes still unexercised for admission.

Open follow-ups: the export island and HTML-parser boundary (M5, by reading
only); model agreement (VER-7); streams (C9); ownership and boot (L1, L2).

## 9. What this does not give you

- Proof that the TypeScript matches the model beyond what conformance exercises.
- Anything about performance, rendering, or WKWebView behaviour.
- Coverage of code no invariant names. The catalogue is the boundary; extending
  assurance means adding a row first.

Card R round four adds Unicode same-lineage/surrogate-splice coverage (600 default /
16,800 large pairs), byte-less replacement response ordering, canonical import shape
checks, unfenced-deletion protected preimages, and payload-sized metadata benchmarks.
Pinned-main controls now archive the full server source and SDK. The two moved-pause
trash tests are explicitly sequential on production; only W8-STAMP, W8-COALESCE and
mirror/trash claim blocking-PID contention evidence. See `page-revision.md` for the
exact restore/import subtree-loss, history-growth and whole-page-CAS limits.
