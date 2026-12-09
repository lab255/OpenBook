# Card R: revisioned page writes

Base: `a99c1acbf0a8d1f6a4031e47410494e11d35c210`. This card closes the original C5-JSON, C5-OBSERVATION, C5-DEPART-ORDER, C5-DEPART-PEER, W6 and revision-aware W6-cold traces; the original revision-less foreign capture remains explicitly pinned as W6-COLD-LEGACY. It does not claim general collaboration correctness.

## Durable boundary

Migration `0033_page_revision` backfills `rev` and `content_epoch` to one. A database trigger increments the safe-integer revision for every changed page row, including metadata, imports, restore, ledger and optional persister writes; a true SQL no-op keeps its revision. Read/write responses and page events expose the revision. Clients order content by revision; timestamps remain the old-server fallback. A delayed load cannot lower an event's watermark. Migration `0034_page_revision_watermarks` retains each id's last revision through purge, so reuse cannot go below a live client's watermark.

An existing page's binary PUT locks the row and checks contiguous state-vector and delete-set coverage. A covering stored snapshot needs no Y.Doc construction, encode or projection; otherwise it applies the covering submitted snapshot or one merged update and projects once. Both departure orders preserve insertions and deletion sets. The response includes the merged binary so the editor observes everything now durable, including state absent from its capture. A first save uses an advisory lock and reread because `FOR UPDATE` cannot lock an absent row. Permission/trash checks precede the merge; rejected writes do not change the row or its revision.

JSON writes carrying `expectedRev` use CAS. On mismatch the typed 409 includes the current page and reason. `modifyPage` rereads and reapplies intent at most twice; it never retries foreign-history errors. Legacy JSON writes remain accepted by default and patch the stored Y.Doc, so live clients see their additions and deletions. Unchanged table/canvas subtrees are untouched; changed ones are reseeded as individual blocks. The shared SDK projector from #469 handles moved table rows, canvas pointArity and nested shape state; its gated silent refresh remains in the store path. Keyed LCS patching retains unchanged blocks across insert/delete/reorder/nesting. Only genuinely moved subtrees take the same clone input path as client moveBlock, preserving #464 aliases. Concurrent typing inside that moved subtree has the same loss boundary as client moves (C5-JSON-MOVE); typing elsewhere survives.

Version restore, mirror and backup overwrite patch version JSON onto the current lineage when its projection round-trips exactly. They keep contentEpoch and bump only the ordinary revision. No usable current binary or a projection mismatch falls back to reseeding; explicit `replace: true` also retains replacement semantics. Those replacements stamp contentEpoch with the resulting revision. Explicit replacement of an existing page requires its current `expectedRev`. Pre-epoch captures from revision-aware clients are refused; foreign/corrupt binary updates are refused rather than unioned into duplicate content. Restoring identical projected content retains the live history and epoch. An unreadable stored binary is opened from JSON and its first save requests an explicit revision-checked reseed. A clean open editor adopts an EditorJS-only replacement; unsaved typing is retained behind the conflict state.

## Seeds and compatibility

JSON-only blockdoc seeds hash page id, contentEpoch and canonical JSON with SHA-256. A 52-bit prefix plus 2^32 places seed client IDs outside normal Yjs random uint32 user IDs; the full hash detects truncated-ID collisions. Missing block/cell IDs and alias writes are deterministic. Independent module instances are tested across the block catalogue, nested blocks, table generated IDs, canvas pressure and #464 aliases. Two builds must encode identical bytes or the page uses the explicit foreign-history fallback. Edits resume under a fresh random user ID; undo and awareness retain their usual identity. An artificially colliding live ID is reassigned by Yjs on update integration.

Before exposing a document to the editor, the component records its pristine seed snapshot. State equality (not this tab’s edit count) determines whether a seed is still clean; relayed typing counts. Seed-only foreign conflicts adopt the server document silently (response, page event or durable lookup prompted by a foreign relay root). Unsaved user changes are never discarded: automatic saves stop and the four locales show a conflict with local JSON export and explicitly confirmed reload actions. Pane navigation, browser close and native close guard retained edits (library switch, load retry and trash-before-confirm remain C5-CONFLICT-NAV); a covering observation clears the conflict. A refused capture rejects rather than publishing saved. This is C5-SEED-CONFLICT, mixed old/new builds or different JSON bases/epochs; automatic rebase is not implemented.

`packages/server/scripts/record-revision-main.mts` executes main's store and migrations from `git show`, removes its temporary files, and generates `revision-main-seeds.json`. In both commit orders, main without relay retains only the last writer's typing; with mutual relay it retains both strings in two duplicate blocks. Its EditorJS restore control confirms that the revision-less old capture replaces the restored page. No main implementation is vendored.

The persisted instance option `requireJsonRevision` defaults off and is exposed through the owner settings API (the constructor override remains for tests). When on, it refuses revision-less edits. New binary clients identify themselves with expectedRev or revisionAware:true. Without either, shared-history binary bodies union exactly like upgraded writes, preserving the epoch and ordinary history coalescing. Only structurally foreign bodies are compatibility replacements: the epoch advances and the first and class-prioritized latest protected boundary preimages are retained inside each coalescing window (C5-BINARY-LEGACY). Migration 0037 pins that boundary for 45 seconds against pruning; follow-up shared saves coalesce; later protected writes update only a second rolling slot. This avoids sending old tabs a foreign-history error they cannot handle. In strict mode old savers still retry generic HTTP failures; no truthful legacy response code makes them terminal. Strict mode therefore requires client rollout; it is not a server-side cure for old-client upload loops. This closes C5-JSON-LEGACY's stale omission and C5-EDITORJS-LEGACY, but not changed table/canvas subtree concurrency. A separate C5-EDITORJS-WRITE covers an ordinary revision-less EditorJS-only PUT over binary content: accepted as a visible replacement, first/latest boundaries in a window retained in protected version history, and strict mode refuses it. Main performs the same overwrite, but its 45-second history coalescing can omit the exact replaced version (confirmed by the committed main control); the new history and live conflict behavior improve that case. Older clients still work at the accepted compatibility boundary; newer clients against old servers omit unavailable revisions and retain timestamp ordering. Migration rollback must retain the columns/trigger until every new binary is removed; deleting them while new code runs breaks reads/writes. Returning to an old server loses union/CAS semantics even if the columns remain.

## Shipped callers

- MCP direct writes: `append_to_page`, `append_blocks`, `update_block`, `update_block_props`, `delete_block`, `move_block`, `insert_blocks`, `set_kit_value`, `delete_row`, and the shared form-configuration writer now use `modifyPage`.
- SDK `importAssets` rereads/reapplies placeholder replacement, reusing uploaded assets; `modifyPage` is exported for other callers. `appendTextToSnapshot` / `appendBlocksToSnapshot` are pure transformations, used inside these retries. SDK imports/templates/sample creation create new pages and need no base token.
- UI artifact asset replacement uses `modifyPage`; stored-page Yjs edit/review helpers send the base revision and retry against the latest page. The main editor sends its observed revision and adopts the merged response. The exported, currently unused opaque `usePagePersistence` hook sends its loaded revision but cannot reapply an unknown edit operation: its caller receives the conflict.
- MCP generic append/insert/props/delete/move operations can change tables/canvas; `delete_row` changes an in-page table. SDK block helpers accept both types. No special canvas mutation tool exists. A changed table/canvas block loses only unconfirmed edits inside the replaced subtree; a test preserves concurrent outside text.
- AI agent existing-page edits propose review operations; its direct writes create new JSON blockdoc pages. Navigation's blank-page creation still emits EditorJS-only snapshots; duplication preserves a legacy source, SDK append preserves an existing legacy page, and old version/backup restore/import can supply EditorJS-only content. These are the surfaces behind C5-EDITORJS-LEGACY. Existing-page EditorJS-only writes can come from MCP `append_to_page` (now `modifyPage`/expectedRev), consumers of SDK `appendTextToSnapshot` (pure transform; shipped MCP consumer supplies expectedRev), and the exported unused `usePagePersistence` hook (now expectedRev). New-page creation/duplication has no base revision. Restore/import are explicit privileged replacements; raw SDK `savePage` leaves the caller responsible for its optional token.
- Mirror import intent/CAS integration (M1), optional persister cache lifecycle/deadlock findings (C3/C6/W8-CHECKPOINT) remain outside this card. Their durable row writes increment revisions. Mirror import now decides under the page lock and patches supported current history; fallback alone uses reseeding. M1 base-revision policy remains separate. M6 mirror patches retain pending text or its preimage; a foreign old-bundle replacement can still lose last-holder typing (M6-DIRTY-EVICTION): the checkpoint is refused, the obsolete cache is dropped after a valid canonical response, and generic failures back off exponentially to 30 seconds. The persister itself has no conflict UI; an editor observing the replacement keeps unsaved edits behind export/reload recovery. An importer can use `expectedRev` and explicit `replace` with the revision it actually read.

## Converted tests and controls

| Test | Old expectation → new expectation |
| --- | --- |
| `ConnectedPageDocument.c5.test.tsx`, equal and older timestamps | Distinct snapshot suppressed → higher revision adopted; repeated revision ignored. |
| `BlockPageDocument.test.tsx`, C5-JSON | Stale tool snapshot loses user edit, next key loses tool block → stale base refused, reread/reapply preserves both on reload and next key. |
| `saver.lifecycle.test.ts`, C5-DEPART-ORDER | Older own PUT erases departure edit → real union retains it. |
| `saver.repair.test.ts`, C5-DEPART-ORDER | Older capture erases parallel repair → real union retains it. |
| `saver.lifecycle.test.ts`, C5-DEPART-PEER | Departed capture erases peer edit → union retains peer edit. |
| `writeHttp.conformance.test.ts`, W6 | No rev, expectedRev ignored → rev returned, stale JSON base gets 409/current page. |
| `mirrorCollab.conformance.test.ts`, M6 JSON and binary retry characterisations | Two JSON import losses → zero in the same three schedules and reload; compatible binary checkpoints → merged pending text, no refusal; foreign old-bundle replacement remains the narrowed eviction residual. Original replacement mutation still loses two schedules. |
| `pageContent.test.ts`, canvas projection characterisations | Server/client mismatch → identical shared projection; same canvas scenarios retained. |
| `collabPersist.conformance.test.ts`, ordinary VER-3 W6-cold | Evicted checkpoint lost to history-less stale capture → capture refused, persisted-only reload retains checkpoint; original fake replacement remains a failing-invariant mutation probe. |

No saver golden timing entries change. Three ConnectedPageDocument request-shape assertions now include revisionAware:true; their revision/reseed expectations are unchanged. The C1 test-only clone-provenance plugin follows the extracted shared clone conversion; all loss-detection mutation assertions remain unchanged. W6-cold supplies expectedRev to distinguish the upgraded writer from the newly explicit legacy replacement residual. Main-generated seed fixture is new. The ordinary W6-cold conversion was explicitly approved; it was introduced in VER-3 `0da201cd`.

Baseline reproduction: six C5 KNOWN tests passed (52 skipped); W6 KNOWN test passed (two skipped). Desired observation assertions failed twice before revision gating; departure assertions failed three times before union; new metadata assertions failed twice before the migration; binary union assertions failed twice before merge; foreign-seed response assertions failed twice before adoption. Ordinary EditorJS replacement failed its strict/history assertions before the visible replacement branch; the new branch passes and restores the exact captured binary. The converted JSON/W6 scenarios were first reproduced as green KNOWN tests; their desired assertions were installed with the production change, not claimed as separate red-first runs. Additional red/green pairs: EditorJS event adoption 2 failed → 2 passed, stale initial-read watermark 1 failed → passed, corrupt stored binary reseed 2 failed → passed.

## Bounds and measurements

Real-store races pause after the locking read, submit the other transaction while the lock is held, and force both orders. Reloads create new documents from database bytes. Binary corpus includes inserts, text deletions and block deletions. The reference is independent CRDT integration; the actual main replacement path runs in the committed cost and seed controls. The earlier 58/590 “replacement-control losses” figures were just last-capture divergence, not executed replacement code, and are withdrawn.

| Corpus | Default sessions / orders | Large sessions / orders | Losses |
| --- | --- | --- | --- |
| Binary union | 30 / 60 | 300 / 600 | 0 |
| Keyed JSON versus typing | 32 / 64 | 256 / 512 | 0 |
| Canvas/table projection union | 12 / 24 | 100 / 200 | 0 |

Same-run PGlite cost: one 5,000-block stale save after 2,000 history edits, two warmups and seven samples, milliseconds (non-gating):

| Variant | Decode | Merge | Encode | Projection | SQL | Other | Total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Main | 0 | 0 | 0 | 0 | 36.39 | 20.42 | 56.81 |
| Reviewed f57ee2ac | 44.40 | 8.32 | 13.73 | 1.98 | 36.56 | 23.19 | 128.18 |
| Current | 40.28 | 0 | 0 | 0 | 35.99 | 21.81 | 98.09 |

These are whole saves, not per-block costs; PGlite serializes other writes for the transaction duration. On the final round-one CI runner (2f257a48), the three-way probe measured:

| Backend / version | Decode | Merge | Encode | Projection | SQL | Other | Total ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| PGlite main | 0 | 0 | 0 | 0 | 42.38 | 30.38 | 72.76 |
| PGlite reviewed | 80.35 | 16.40 | 24.97 | 7.14 | 42.09 | 40.72 | 211.66 |
| PGlite fixed | 67.70 | 0 | 0 | 0 | 44.09 | 32.39 | 144.18 |
| Postgres main | 0 | 0 | 0 | 0 | 77.07 | 33.52 | 110.59 |
| Postgres reviewed | 86.82 | 18.63 | 31.55 | 8.31 | 76.53 | 38.87 | 260.70 |
| Postgres fixed | 68.91 | 0 | 0 | 0 | 78.03 | 31.77 | 178.70 |

These covered-stale saves cost 31.9% / 31.5% less than the reviewed candidate on CI, still 98.2% / 61.6% above main. True concurrent unions need the remaining merge/encode/project work; zero in those columns is the coverage fast path, not a claim that union is free. The original reviewed PostgreSQL one-save figure was **337 ms**, not 357 ms. Stale capture / union / latest binary remain **435,996 / 481,881 / 481,881 bytes**: union retains 45,885 bytes absent from the stale capture and adds zero bytes over the latest state.

The committed cost probe fixes its Yjs client ID so varint widths and binary sizes are repeatable across backends. The size increase over the stale capture is retained history, not a second copy of the document. PostgreSQL runs the same corpus and non-gating benchmark in `pageRevision.pg.ts`, using separate connections for overlapping transactions; no local PostgreSQL is available. The CI convergence job also runs the large PGlite corpus. CI results belong in the PR after completion.

Targeted local runs: 147 UI tests (13 files), 36 server revision/content/HTTP/persister tests (four files), seven model tests; 61 SDK tests, 20 trash/token gate tests, MCP blocks 80, tables 54, forms 40 and page tools 17 checks. The model exhausts 3,203 states / 6,690 transitions and retains the last-writer-wins mutation. Lean follow-up: `revision` and `generation` enter the state; compatible checkpoints union, replacement increments generation, and stale-generation checkpoints are refused. New properties are Rmerge and Rmonotonic; existing C3 policy failures are unchanged.

The older saver acceptance corpus still models legacy transport; it checks that this card did not alter normal timer/retry behavior. Server union races and the converted departure tests supply the new durable-boundary evidence. Viewer baseline is 1,942,405 raw bytes, SHA-256 `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4`; the required outcome is exact equality, not merely staying under budget.


## Round-one verification notes

C5-JSON boots real PGlite inside a UI test; fake timers do not virtualize database startup. Ten isolated and ten full UI runs passed. A controlled delayed database load reproduced the cleanup cascade; afterEach now always restores timers, the test has a 30-second budget, and the remaining 80 ms sleep is replaced by an observable latch/wait. C1/C2 timing belongs to #469 and was not changed here.

Before this round, eight of nine directed review checks failed on f57ee2ac. After the projection merge, six remained red. The added peer-typing refusal, conflict recovery, navigation guard, HTTP read guard, identical-projection restore and conflict-clear tests were also observed red before their corresponding fixes. Final local/CI counts are reported in the PR after checks complete. No timing gate was added to the performance probes.

The first round-one CI run finished 16 passing / 3 failing checks. Two failures were the same empty-canvas negative control: an unchanged capture took the new coverage skip, so the intentionally broken projector was not exercised. The control now sends a real property edit and keeps its 500/RangeError assertions. The gutter creation failures exposed string-valued text accepted by the client constructor but omitted from shared seeding; strings now seed and patch like rich-text runs. A directed concurrent-capture/reload test also caught the trusted apply path missing revisionAware and advancing contentEpoch; that internal call now identifies itself. These fixes have red/green traces; final CI is recorded in the PR.

## JSON shape acceptance follow-up

The string-text 500 was a regression introduced by the shared seeder and missed by the initial unit corpus; the gutter e2e caught it. `pageJsonShapes.test.ts` now runs the actual extracted main store as the acceptance oracle, in independent migrated databases. It enumerates all 48 catalogue types across seven text forms (missing, empty string, string, Unicode/newline string, empty runs, rich attributed runs, nullable text), six canvas pressure/arity combinations, twelve EditorJS forms with four data variants, generated/nested ids, plugin props and empty documents. Each of 396 shape templates exercises create, revision-less update and revision-aware update, followed by a persisted read. The large bound uses eight seeded payload rounds (3,168 shapes). Local results: default **1,182 main accepts / 1,182 head accepts**, large **9,456 / 9,456**, zero acceptance regressions. The default took 6.2 seconds of test time. This acceptance property is separate from the JSON/CRDT content-equivalence and concurrent-retention properties above; it does not claim to enumerate arbitrary malformed JSON.

## Further cost reduction (not implemented)

The remaining CI overhead over main is approximately 71 ms on PGlite and 68 ms on Postgres for the measured covered-stale case. Almost all is the 68–69 ms decode bucket: base64 conversion plus parsing both updates into contiguous-clock/delete-set evidence. The current fast path already skips Y.Doc construction, union, encode and projection when stored state covers the submission, and skips union when the submission covers stored state. State vectors alone cannot safely eliminate that parsing: deletion-only changes and pending relay frames are counterexamples already pinned by this card.

A next optimization could retain validated coverage summaries keyed by page revision/binary identity, eliminating reparsing the stored update, and use a lower-allocation parser or measured bulk base64 decoder for the submission. It needs bounded-cache or schema design on both backends, invalidation on every write/replacement/purge, and the same delete-set/pending-frame/foreign-history controls. Client-supplied vectors cannot be trusted as proof of the body. Eliminating the whole decode bucket would be an optimistic upper bound of about 69 ms saved, not a measured achievable speedup; removing only the stored-side parse saves a subset that must be benchmarked. No further optimization or new timing gate is included here.

### Legacy EditorJS before the first binary checkpoint

An ordinary changed EditorJS-only snapshot advances the content epoch even when the stored page has never held binary state. A pending upgraded first binary checkpoint is refused rather than erasing that tool write. Both forced transaction orders and persisted reload are tested on both backends: tool-first retains the tool content and requires explicit recovery of local typing; binary-first makes the tool re-read and reapply, retaining both. This is part of C5-SEED-CONFLICT, not a claim that both edits are automatically durable. Extracted main accepts the late capture and loses the tool append. Metadata-only/no-op writes retain the epoch, and ordinary EditorJS history coalescing is unchanged. Strict mode also fences legacy EditorJS-to-EditorJS writes without a base revision.

### Bulk revision overhead follow-up

The 0034 trigger caused the trash-scale CI failures: every changed row performed an indexed watermark upsert plus full-row JSON conversion. The red write-amplification probe recorded 200 auxiliary writes for 100 rows updated twice. Additive migration 0035 keeps live revisions on their locked page row, compares records directly, and captures deleted rows through one AFTER DELETE transition-table statement. It preserves purge/reuse watermarks, including cascade deletes, without auxiliary SQL per updated row. No existing timing ceiling changes.

Matched local PGlite means (one warmup, three samples; 150 small databases and 3,000 unrelated pages; actual extracted main store/migrations):

| Rows | Operation | Main | Before fix | Fixed |
| ---: | --- | ---: | ---: | ---: |
| 2,000 | Restore | 30.08 | 60.98 | 32.17 |
| 2,000 | Migration | 29.80 | 62.02 | 35.84 |
| 10,000 | Restore | 120.61 | 308.20 | 148.77 |
| 10,000 | Migration | 125.85 | 311.99 | 159.79 |
| 30,000 | Restore | 361.62 | 949.15 | 451.61 |
| 30,000 | Migration | 379.52 | 973.76 | 477.04 |

Milliseconds, non-gating. Before/after were separate matched runs; their main measurements were within 2 ms at 10k/30k. Revision advancement still has a row-trigger cost (~25–26% at 30k), but no longer a second indexed write per row. `revisionScale.test.ts` reports actual main/head at all three sizes in CI; the existing fixed/relative trash-scale gates remain independent.

The new unconditional page lock also exposed W6's existing comment-overlap regression in CI. Page saves and the insert-revision trigger use `FOR NO KEY UPDATE` (0036) so concurrent writes still serialize while a comment's foreign-key `KEY SHARE` pin remains compatible. W8-STAMP and W8-COALESCE were added by VER-1 commit 09887bfc: they now assert stable attribution and one prior-version capture, respectively, with the same concurrent/reload scenarios. Their extracted-main mutations retain the old reattribution / two-version expectations and fail the new invariants. Only those two registry rows were removed; W8-CHECKPOINT is unchanged.

The trash-between-prior-read-and-UPSERT schedule is now impossible on the locked production path. Its refusal, empty-history and restored-content assertions are unchanged: production gates immediately before the locking read, while an unlocked-read mutation retains the original after-read interleaving. Both variants still force trash to commit before the write can proceed; this is not a relaxed trash policy.

## Round-two compatibility and remaining limits

Old and upgraded clients with shared structural history now union under the same lock. History is identified by overlapping Yjs struct intervals (including pending frames), not a capability marker; coverage still requires contiguous clocks plus delete ranges. Foreign seed hashes or disjoint histories do not union. A forced observation covering the local state clears conflict and guards, including relayed typing. A viewer is never considered to have unsaved changes and simply adopts replacements.

Destructive foreign legacy replacements retain at most two protected preimages per page per 45-second coalescing window: immutable first and class-prioritized rolling latest. Middle preimages may be overwritten. Migration 0037 protects that boundary from retention for 45 seconds; 60 subsequent shared-history old saves coalesce ordinarily. Tests additionally force the boundary below the retention rank cutoff and restore it. The same cases run on both backends. JSON update identity normalization uses the create seeder, reserves explicit IDs, and repairs empty/duplicate IDs deterministically, including nested content and retries. The seed hash changes for malformed identities so repaired payloads cannot reuse old malformed struct identities.

Mirror imports lock before deciding and patch supported binary history, retaining the epoch; fallback replacements advance it. Identical backup imports and restores retain revision and history. W8-STAMP/COALESCE now gate both writers before the lock and require `pg_blocking_pids` to witness the loser blocked on the winner, in both orders; their extracted-main mutation probes are retained. The original revision-less W6-cold trace is separately pinned with its recoverable overwrite outcome. M6 pins last-holder checkpoint eviction and touched-subtree loss. The original plain-text schedules retain typing or a preimage, but that is not a guarantee for arbitrary imports.

Not closed: C5-CONFLICT-NAV's library switch/load retry/trash-before-confirm paths; C5-METADATA-CAS's whole-page CAS after a rename; foreign legacy replacement and changed/moved/reseeded-subtree concurrency. A content-only CAS shortcut is deferred because a full submitted page also carries metadata: accepting it against a newer rename could silently revert that rename. Shipped read/modify/write callers reread and reapply with bounded retries.

### Ordinary-page cost and deferred summary

The committed non-gating comparison now runs 50, 200 and 1,000 blocks with 50 history edits, plus 5,000 blocks with 2,000 edits, on both backends (two warmups, seven samples). Final local PGlite round-two whole-save means:

| Blocks | Main ms | Candidate ms | Added ms |
| ---: | ---: | ---: | ---: |
| 50 | 1.76 | 2.40 | 0.64 |
| 200 | 3.21 | 4.92 | 1.71 |
| 1,000 | 11.47 | 18.68 | 7.21 |
| 5,000 | 55.63 | 97.61 | 41.98 |

These are covered-stale save measurements, not union worst cases; PostgreSQL results require CI. The manager deferred persisted summaries. A separate non-gating split decode probe measured stored-side 19.86 ms and submitted-side 17.41 ms locally. Applying that ratio to the round-one CI 68–69 ms decode bucket estimates roughly 36 ms saved by a validated stored summary: PGlite 144→108 ms, PostgreSQL 179→143 ms, not measured outcomes. A plain state vector is insufficient (deletions, pending structs, seed identity). An additive summary needs write/import/restore/purge invalidation, cache-only revision exclusion, and independent safety tests. No such schema or cache is built in this PR.

Final round-one CI bulk comparison at 2f257a48, milliseconds (main → head): 2k restore 59.08→50.42, migration 42.54→51.36; 10k restore 170.86→196.27, migration 178.96→215.19; 30k restore 523.14→598.09 (+14.3%), migration 507.71→609.03 (+20.0%). Existing ceilings are unchanged.


## Round-three history and replacement boundaries

Replacement adoption decides whether the editor was dirty against its pre-event durable baseline. A fully saved writer adopts silently; any genuinely unsaved local or relayed change stays behind the existing conflict recovery UI. A covering replacement clears the conflict. Reload rechecks changes made during confirmation or the network fetch and asks again before discarding them.

Shared history requires equal retained overlapping structs (content and parent/origin identity, normalized across splits). Erased overlapping ranges require that side's deletion proof. Accepted limit: two unrelated histories that collide on a client id where the colliding range is erased on at least one side cannot be told apart structurally and are unioned (C5-ERASED-COLLISION). Only expectedRev fences an earlier content epoch; revisionAware:true alone does not. Unfenced writes with no retained matching overlap capture a protected preimage only when their result loses prior content or newly duplicates a logical id, including marker-only calls. The default-off persister now loads revision with its base, passes it to saveServerDoc, and advances it after acceptance. A stale-epoch checkpoint is refused and its invalidated cache dropped, like a foreign checkpoint; this does not recover edits held only by that dropped cache (M6-DIRTY-EVICTION).

Old tabs still double mixed JSON-only seeds and fallback reseeds (C5-OLD-JSON-SEEDS/C5-RESTORE-FALLBACK). Ordinary restore/import is now patched on the current lineage: main undoes same-history restores and doubles independent versions; head retains one restored block in both cases. A retired lineage reintroduced after replacement captures the clean current preimage when it destroys prior content or newly duplicates a logical id. Destructive mirror edits may retain automatic first/latest boundaries per coalescing window; unchanged mirror/backup/restore content preserves revision and epoch. Every recovery claim is bounded: protected preimages cannot be pruned for 45 seconds; afterwards ordinary keep-50 retention applies, and 60 newer versions can evict one at 46 seconds. This is not indefinite recoverability.

The existing `/updates/apply` endpoint applies a delta before the full-save history check. A full unrelated body therefore doubles content on both main and head. It cannot be distinguished from a valid empty-base first insertion without a base token (C5-APPLY-FOREIGN). The pre-stack serverPersist test's legacy-row setup now uses SQL only for its JSON-only leg; its 409 and byte-identical no-write assertions are unchanged. Accepted JSON writes no longer create such rows. The unused exported usePagePersistence hook can save before loading and remains C5-PERSIST-BEFORE-LOAD.

Concurrent migration boot serializes migration-ledger creation and each pending migration with the same transaction advisory lock, rechecking the ledger under it; 0034–0037 DDL is repeat-safe. W8 and mirror/trash tests print pg_blocking_pids evidence for both forced lock orders. No persisted binary summary was added; the follow-up remains deferred.


### Restore policy correction within round three

The first parity control covered only independent history. A same-history control found main undoing the restore (one newer block), while the first candidate doubled it (two blocks). The manager ruled that restore must edit the current lineage. HTTP and LocalDataClient now select that store intent explicitly. Mirror and backup overwrite reuse it cheaply inside their existing per-page locks; no new SQL is required. The keyed patch is accepted only when the resulting canonical projection equals the version JSON; otherwise the existing reseed/epoch fallback remains. Identical content remains a no-op. Version restore always captures its exact pre-restore version as an immutable version outside the boundary slots; mirror boundaries follow the destructive-content rule.

Old-client controls now reload one restored block for same-history and independent-history versions, with zero repair PUTs on head. Main retains its old outcomes as mutation controls. New clients keep the same bound Y.Doc and do not enter conflict; pending edits to untouched blocks merge. A restore that deletes/reseeds a subtree can discard pending typing there, exactly like another user's deletion (C5-RESTORE-SUBTREE). A write committed before restore may intentionally be reverted by the requested version; the forced-order tests distinguish that from an unsaved edit merged after restore.

Conversions under this ruling: R2.7 mirror epoch bump/refusal → stable epoch/compatible union (same scenarios, both orders, exact preimage/reload); M6 binary/JSON checkpoint refusal → compatible checkpoint with import retained; original M6-DIRTY-EVICTION mirror trace → pending text or preimage retained in all three schedules. The old destructive-checkpoint mutation still loses the import in two schedules. M6-DIRTY-EVICTION is narrowed to a foreign old-bundle replacement; the cached checkpoint carries its loaded revision and is epoch-refused, losing last-holder dirty state in two schedules. The previous broad old-tab restore doubling row is replaced with C5-RESTORE-FALLBACK. Supported table/canvas versions round-trip in 48 default / 200 large restore cases (both pressure modes/arities, moves, spans); round four canonicalises unknown blockdoc metadata too; the legacy/no-current-binary fallback remains pinned.

Restore cost is measured separately from covering saves: local PGlite, 5,000 blocks with
1,000 history edit pairs, two warmups/seven samples: main 55.21 ms, patched restore
144.59 ms (decode 23.02, encode 10.15, projection 4.76, SQL 38.59, other 68.07).
Version/current/restored binary sizes: 435,996 / 481,881 / 467,979 bytes; main
replaces with 435,996 bytes. The committed benchmark also runs on Postgres in CI;
these measurements are non-gating and are not ordinary-save latency estimates.


## Round-four Unicode, replacement ordering and import normalization

Migrations added by Card R start at **0033**; **0038** splits payload comparison into
`BEFORE UPDATE OF data`, with explicit metadata-field comparisons in the other trigger.
A trash/restore/position update that does not set `data` cannot invoke payload comparison
or detoast that column. The red-first test replaces the payload trigger function with an
exception and proves metadata writes still work. The committed scale benchmark now also
uses 2,000 rows with 20 KB and 200 KB payloads on both backends. Local PGlite means
(main → head, ms): 20 KB trash 48.80→49.38, restore 25.83→33.30; 200 KB trash
45.57→49.98, restore 24.42→29.54. No timing ceiling is relaxed.

`replaceText` and IME `diffText` snap splice endpoints to code-point boundaries; the
server's attributed-text patch is pinned by the same Unicode cases. Extracted main
already corrupts `x😀😁y → x😁y` to U+FFFD in both ordinary editing helpers. The
history comparator normalizes clipped surrogate halves exactly as Yjs does at split
boundaries for the realistic Unicode corpus; malformed-input limits are recorded below. Default600 /
large16,800 same-lineage pairs cover astral characters, emoji ZWJ and combining marks;
zero false foreign refusals. Retained BMP contradictions remain foreign. The editing
fix is folded out of the standalone viewer, preserving its exact bytes/hash.

Each projected capture carries the revision/epoch of the state its **document incorporated**,
not the latest event watermark. Event receipt alone never advances that document base.
A byte-less replacement also contributes empty durable coverage. Saves recheck suspension
after projection/refetch, and stale captures keep their old revision for server refusal.
Same-epoch stale-base failures retry by reprojecting after incorporation (at most three
attempts per dispatch); foreign unsaved content remains a visible conflict. Ordinary
failed-save scheduling applies if those attempts are exhausted.

A response confirming the exact current local capture permits adoption of a pending
replacement: it no longer strands a fully saved writer. New typing since that capture
still conflicts. Corrupt seed repair reuses its own submitted binary and merges later
same-history typing, including response-before-event. That seed-only exception ends as soon as valid server binary is incorporated; later forced replacements use the normal adoption/conflict rule. Unresolved permission retains ordinary optimistic saves and holds local typing if a replacement arrives, without conflict UI or guards. Once permission resolves, a writer receives the conflict state and a viewer adopts the replacement; a confirmed viewer never saves or arms guards.

Imports/restores canonicalise JSON before identity/exactness checks, ignoring a disagreeing
binary island: JSON wins. String text, empty attrs/props, missing editor/v and physical table
order normalize. Unknown **block-level** keys are preserved in a server-projected CRDT root
(`_blockJsonExtras`) that travels in binary updates even through older renderers; main
preserves those keys too. An identical legacy import remains a no-op; if its unknown fields existed only in JSON, the next real binary save hydrates them before regenerating JSON. Unknown blockdoc envelope keys remain ignored. Id-less import
IDs follow page ID and structural position, not a content hash, so editing one block
retains other identities and unsaved typing. Explicit IDs win. Reordering id-less blocks
still has positional identity semantics; provide IDs for logical moves. Missing usable
current binary, EditorJS targets, or a remaining canonical codec mismatch take the
reseed fallback. Foreign-root relay frames are dropped and trigger a refetch.

Protected preimages for unfenced removal require **no retained matching overlap**.
Old-tab, marker-only and `/updates/apply` backspaces on shared retained history use normal
45-second coalescing: the 120-backspace case leaves one current-window version plus the hour-old rollback
point. This is not a general one-version guarantee: the 60-save erase/retype burst leaves three versions including the old rollback point (two protected); the stale-erased-writer burst leaves two including the rollback point (zero protected), since dropped typing destroys nothing in the current page. All survive pruning in those traces. A forced/client-ID-collision retained-prefix case can erase
text and gets ordinary coalescing (C5-ERASED-COLLISION); entirely erased/no-overlap removals
get at most two protected boundaries per page/window. Protection lasts 45 seconds, then keep-50 applies. The mixed legacy/aware
corpus, including deliberate foreign replacements, records per-page calendar-minute capture
buckets: default24 sessions mean2.083/max3; large128 mean2.164/max3. These short synthetic
sessions are not an estimate of normal-user save traffic; max3 is asserted.

### Round-five remaining Unicode limits and evidence

`C5-SURROGATE-COLLISION`: unrelated forced-id-1 histories differing only at a surrogate
pair already split/repaired to U+FFFD can be unioned. Structural comparison cannot recover
the erased character; expectedRev still fences different epochs. `C5-MALFORMED-UTF16`:
lone surrogates and raw mid-pair insertions into already malformed text can still be
false-foreign (23/200 deterministic malformed sessions). The zero-false-foreign claim is
limited to the realistic Unicode corpus; ordinary app edits now avoid splitting pairs.

The metadata-column coverage test fails if a new pages column is absent from content,
revision-output, or metadata classification; an added-column mutation pins the guard.
Main archive fixtures remove their own temporary directory on close/exit. Existing owned
archives were cleaned without touching other worktrees. Nine new client assertions fail
against reviewed4643326e (two sibling orderings already pass); N1's three backspace traces,
N4's three import traces and archive cleanup also reproduce red before their fixes.

### Evidence scope and retained costs/limits

Main parity now uses a **git archive of the entire pinned server source tree and SDK**,
not main's store/migrations atop head dependencies. Provenance checks compare archived
store, migrations, collabPersist and SDK source against the pinned SHA. Main's restore,
seed and /updates/apply outcomes remain as reported. The `containsHistoryClient → true`
mutant now fails the new-peer/no-extra-version test. The original revision-less C5-JSON
schedule is restored beside CAS: the legacy stale JSON can remove the user's earlier
text, but its agent block is adopted and survives the next keystroke/reload.

The two moved-pause trash tests are explicitly labelled **sequential on production**:
trash commits before the first locking read. Only their unlocked/main controls retain
the after-read overlap. They do not prove a between-read-and-UPSERT production race.
W8-STAMP, W8-COALESCE and mirror/trash are the three contention tests with six printed
`pg_blocking_pids` witnesses (both orders).

An import/restore that moves, retypes or re-ids a block, or changes any cell of a table,
can discard pending typing in that touched subtree, **with no preimage of the unsaved
typing**. Main keeps the typing and loses the import instead. The original M6 plain-text
schedule's retention claim does not extend to these cases; four additional reload/history
KNOWN VIOLATION C5-RESTORE-SUBTREE traces pin them. A prefix/suffix patch can also
interleave concurrent unsaved typing mid-word. Backup overwrite captures **no pre-import
version**, as on main. An aware full save from an empty/disjoint binary can409 when a
peer has established a nonempty history and the capture has no common struct ancestry.

Binary history grows linearly; no compaction is built here. The independent review
measured20 restore/undo cycles6,004→11,176 bytes and100 new-ID imports3,196→49,160
(main constant). The committed smaller control measures main72→72→86 versus
head72→980→3,245 bytes across20 restore cycles then100 new-ID imports. Its final
main size differs only because the submitted IDs are longer, not accumulated history.

The row lock spans decode/patch/encode/projection during restore, and a bundle import
holds earlier page locks until the entire bundle transaction finishes. The review's
all-5,000-blocks-changed restore cost was about347 ms locally; the committed covering-save
and restore phase benchmarks report their separate inputs, not that worst-case bound.

CAS still uses the whole-page revision: rename, properties, sibling reorder/position,
parent/database movement, trash/restore, visibility/listed/agent policy and timestamp
changes can refuse an otherwise-current JSON write. A separate content revision is
deferred: it needs an additive schema token and consistent transport/epoch/legacy
semantics across every writer; accepting a stale full page against metadata changes
can otherwise overwrite that metadata. Shipped callers reread and reapply boundedly.


### Round-six corrections

Corrupt stored blockdoc binary is re-materialized from its stored JSON using the same deterministic seed as the client when a content write encounters the corruption, under the page transaction lock. Its preimage is captured under the boundary window rule. Healthy saves incur no additional decode; metadata-only paths still do not decode payloads. A corrupt stale-base response advances the retry base without replacing typing. Three failed stale-base attempts pause automatic saving with “save failed”; a new edit permits another bounded attempt. A covering observation clears the failure. Two independent seeded writers, both commit orders and persisted reload, retain both texts without changing the epoch.

Replacement adoption compares the latest snapshot epoch to the document-incorporated epoch, not just the preceding event. A replacement and rename coalesced into one React batch therefore still adopts on a saved tab. Empty-block version restores now project to exactly [] and an identical subsequent restore changes no revision.

Protected boundary captures are page-wide rate limited, independent of writer: at most two per 45-second window; changed version restores always capture separate immutable preimages. The first is immutable; the latest slot is replaced transactionally with a new id, so an old preview either restores its exact bytes or returns version no longer exists. Middle preimages of three or more destructive writes may be lost (C5-BOUNDARY-WINDOW). C5-ERASED-TYPING records an unfenced stale writer typing into blocks another actor erased: the save succeeds but that typing is dropped; main instead lets the stale writer undo the other actor's change. Ordinary retained-overlap edits coalesce as before. The final mixed-corpus capture counts are reported with validation.

Additional limits: a stale binary content PUT can revert a concurrent peer rename, as on main; binary union is not metadata CAS. If permission lookup fails (offline/502), conflict actions and leave guards remain off until remount; replacement-blocked typing can be left without warning. Id-less imports use positions: prepending shifts every identity. JSON deletes (CAS or legacy), backup overwrite and explicit replacement have no preimage of concurrent unsaved typing. Protected versions last one window, then keep-50; strict mode does not make old savers stop retrying.

Conversion/evidence ledger additions:

| Test | Old → current expectation and reason |
| --- | --- |
| BlockPageDocument H2 event-first | conflict → saved/adopted after the exact outstanding capture is confirmed; there is then no unsaved typing to strand. |
| writePath.pg W8-STAMP / W8-COALESCE | stale mtime / duplicate capture → retained newer stamp / one coalesced version; both writers contend at the lock with pg_blocking_pids witnesses. |
| pageRevisionRound4 extra block keys | excluded from rev-unchanged assertion because preserving newly submitted unknown block keys is a real content change; other normalization-only variants remain no-ops. |
| serverPersist legacy JSON fixture | upsert → raw SQL only for the historical no-binary row, since accepted JSON writes now materialize binary; the 409 and byte-identical no-write assertions remain. |
| saver.lifecycle sameState | false → true because server union retains the departing author's capture even after the author leaves. |
| saver.lifecycle reload text | base first → base first last because an older in-flight capture cannot erase the later departure edit. |
| saver.lifecycle peer reload | base a1 a2 → b1 base a1 a2 because a delayed departure PUT unions with the peer's committed b1. |
| saver lifecycle/repair ops size | 1 → 2 because both independently committed operations survive server union. |
| saver.repair has(b) | false → true because a stale capture cannot replace the later durable operation. |
| R3.5 mirror history | one version → first/latest pair under the amended round-six rule; first preimage stays immutable and latest disk58 also survives. |
| H2 unchanged corrupt repair | epoch bump → unchanged epoch because deterministic server healing establishes the seed without a replacement fence. |

N2 mutation evidence is three failing schedules (projection, microtask, refetch); the effect ordering already passed without that fix and remains regression coverage only. It is not claimed as a fourth independent mutation kill.

R3.3 and W6-COLD-LEGACY retain their original second-preimage recovery assertions. Extracted-main controls show neither second preimage recoverable (one coalesced version); head retains both, better than main. C5-BOUNDARY-WINDOW separately pins lost middle preimages, immutable first-slot identity, fresh latest-slot ids and restore of the latest preimage.


### Round-seven history rules and validation scope

Ordinary EditorJS/values-only saves remain ordinary coalescing. The exact failing graph was `save:0:1 → save:0:0`: 830f7d30 produced protected versions0 and1; both bef0bec6 and extracted main produced only ordinary version0. The second row was a protected INSERT, not an ordinary capture or a rolling update. The graph is deterministic; earlier local targeted runs omitted writeTree/pageVersions, and the pre-push hook excludes the server suite. Full server runs are now required locally before every push. pageVersions.test.ts is not run by any PR CI job; no new job is added here.

Migration 0039 records capture class: ordinary 0, automatic 1, deliberate 2, immutable restore 3. Every changed restore captures its preimage outside the two protected slots, as on main. Other candidates capture a boundary only when the **result no longer contains content the preimage held, or newly duplicates a logical id**. Containment compares text (including marks), props, block identity/type and children order, rather than merely id presence. Unique-id append-only imports and stale typing that is dropped without altering current content do not roll a boundary. Corrupt-binary healing replaces the stored encoding and preserves its preimage as automatic evidence.

Automatic captures include destructive mirror imports, erased-history removals, retired-lineage reintroduction and healing. Deliberate captures are explicit replace:true/revision-aware replacements (not internal mirror patch intent). A lower-class automatic capture cannot replace a deliberate latest slot. The first slot is immutable. Equal/higher-class destructive captures may replace the latest slot; middle preimages of those replacements remain C5-BOUNDARY-WINDOW. Restore history is never a slot. Only surplus expired automatic captures superseded inside their own window are evicted preferentially under keep-50. The newest automatic capture of each window ranks like an ordinary version, preserving isolated valuable preimages while preventing an automatic flood from shortening ordinary rollback retention. Normal age limits remain.

Rolling replacement deletes the old id and inserts a new one atomically with the page write. HTTP and LocalDataClient restore read the selected version after locking the page and inside the same write transaction. /updates/apply now seeds a corrupt stored binary from its JSON before integrating the delta; malformed submitted updates still roll back.

Conversions required by F2/F4: erased-only additions marker=false and marker=true no longer assert protected EMPTY history because no current content was destroyed; both retain the empty-page, reload and epoch assertions. The erased-collision test likewise no longer protects its empty preimage, retaining its collision and stale-epoch checks. C5-BOUNDARY-WINDOW now asserts the first id remains unchanged and each latest-slot replacement has a new id, as required for stable previews. R3.3 keeps its original clean-preimage recovery assertion: new duplicate logical ids count as destructive identity replacement.

| Round-seven conversion | Old → current expectation and reason |
| --- | --- |
| Erased-only additions, marker=false | Protected empty preimage → none: the result retains all prior content; empty-state/reload and epoch assertions remain. |
| Erased-only additions, marker=true | Protected empty preimage → none for the same containment criterion; empty-state/reload and epoch assertions remain. |
| Erased collision with empty preimage | Protected empty preimage → none: nothing was destroyed or newly duplicated; collision outcome and stale-epoch refusal remain pinned. |

Round-seven pre-merge local validation: the entire server suite ran 2,177 passing tests, 2 failures and 9 skips (167 files), with 14 sandbox `EMFILE` watch errors. The mirror import timeout accompanied those watch errors. The substantive EditorJS-over-binary recovery failure exposed a missing containment case when the replacement drops structured block identities entirely; that case was fixed without changing the recovery assertion. The subsequent pageRevision/round7/pageVersions/writeTree run passed all 58 tests, including 77 states/222 graph edges; server types and lint passed. This is not a claim that the corrected merged tree has passed the full suite; that run is required before push.

The completed burst probes give the same counts for old-bundle, marker-only and apply writers: stale-erased typing leaves 2 total versions/0 protected; erase/retype leaves 3 total/2 protected, including the hour-old rollback. All five clocked 1,300-save controls preserve the rollback through save 1,300: main retains 30 versions, candidate 32 for erase/retype and 30 for stale-erased (reviewed head lost the rollback at save 1,090). Seven requested production mutations were killed. The default mixed corpus now reports 24 page-minute buckets, mean 1.958 captures, maximum 2; these are synthetic sessions, not a normal-traffic estimate.

Main integration (8744f632, including #468/#469/#470): Card R migrations are renumbered 0033–0039 after main's 0032 trash-batch migration. `trash_batch_id` is classified as metadata in the payload-free revision trigger and cleared by backup overwrite. The move method, its source `FOR UPDATE`, and its repeated destination-ancestor `KEY SHARE` reads are unchanged from main. Content saves/restore take ancestor `KEY SHARE` pins before the page's `FOR NO KEY UPDATE`; that lock remains compatible with unrelated ancestor pins but conflicts with a move of the same row. Descendant saves block the moving ancestor's `FOR UPDATE` as #470 requires. Inverted multi-row acquisition can still produce a deadlock victim; the existing whole-transaction retry owner remains in place for human writes (three attempts), agent writes (their own policy), and bundle import. Restore reads its version only after its page lock, matching capture's page-before-version order; pruning takes version locks without acquiring page locks. Real Postgres descendant-save/move, opposite-move/ring, trash-batch and W8 contention suites remain enabled; no claim of local Postgres execution is made.

### Round-eight retention, healing and History

The mature-page regression is closed for legacy EditorJS replacements and erased old-bundle captures: pruning retains the newest automatic preimage of each window under ordinary keep-50 rules. Surplus expired automatic captures alone receive lower retention priority; a later immutable restore does not make the newest automatic capture surplus. The 1,300/2,600 clocked-save controls compare rollback retention to extracted main.

After two deliberate replacements within 45 s, an automatic destructive write (mirror import or old client) in the same window keeps no copy of typing made in between; main also loses it. Who: anyone combining deliberate replacements with a mirror import or old client inside 45 s. C5-BOUNDARY-PRIORITY pins both writers and reloads.

Immutable restores skip the discarded containment calculation and retain their independent preimages; a two-replacement/typing/restore test kills `immutableRestore = false`. Missing-version restore responses show “Version no longer exists.” and refresh History. Corrupt-binary healing now covers blocks present / empty / missing at both store and HTTP entry points (the earlier F5 variants covered text shapes only).

Review measurements versus 830f7d30, milliseconds for 5,000 blocks: replace:true append 184 → 452; mirror-import append 298 → 575; restore 194 → 255; main JSON write 56. Containment itself measured about 44 ms at 1,000 blocks / 243 ms at 5,000. Ordinary saves are unchanged. This round removes the unnecessary containment call only for immutable restore; these figures describe the reviewed candidate before that short-circuit, not a remeasurement of the fix. A future structural pure-append proof could avoid containment when all existing block content/order and identities are unchanged; it must preserve the duplicate-id criterion and is not implemented here.

Round-eight validation: the entire native local server suite passed **2,251 tests / 9 skipped** across **170 passing files / 2 skipped**, with no failures or unhandled errors. Large round-seven/eight tests passed **31/31**: erase/retype retains the rollback through 2,600 saves (main through 2,209); stale-erased matches main through 2,209. All five default controls retain through 1,300. Red on ce108f94: five server assertions (two mature-page histories, missing-blocks store and HTTP, restore containment) and one History UI test; immutableRestore=false independently loses the typed preimage. The fixed UI file passes 2/2. Viewer remains 1,942,405 bytes, SHA256 `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4`.

### Inherited startup-save race (C5-STARTUP)

The unmodified full BlockPageDocument file failed 3/30 runs on 7526c1d6 (two R3.1 initial-save waits and one H2 commit wait), versus 0/10 on ce108f94. N4 passed both isolated series but failed once in the initial hook. These small counts do not establish a round-eight regression. A probe captured an edit before binding: no save at the one-second deadline or during 15 additional seconds; an explicit save then succeeded. Deterministic tests fail identically on main 8744f632 and 7526c1d6 for binary, legacy and JSON-seeded pages. The behavior is inherited, with no demonstrated increase in real-world frequency from this PR.

Before the fix, a next keystroke saves all typing. Unmount flushes binary/JSON, but legacy incorrectly appears clean and does not flush. Binary/JSON stay Saving; legacy stays Saved. Browser pagehide alone makes no PUT, and the conflict-only leave/close guards do not warn. The fix passes the pristine local snapshot already recorded at installDoc into the saver. Only its first binding checks for missed changes and schedules the normal debounce. A legacy seed is the initial durable baseline, not the already-mutated doc; a JSON seed becomes an ordinary dirty save only if changed. Recompute, rebind timing, seed-only opens and healthy schedule transcripts are unchanged. The legacy regression asserts Saving before debounce and flush/reload on earlier unmount.

Local Chromium measurement: built UI in Next's development shell, five opens per cell (60 total), milliseconds, medians. “Load” is installing the decoded/seeded doc; “mounted” is the parent layout effect after editable DOM is committed. These elapsed intervals include synchronous rendering/effects and **are not entirely keyboard-deliverable windows**. In 16 further opens, neither a queued microtask nor a timer ran before binding. Ordinary keyboard typing in the gap was not demonstrated; the controlled programmatic edit is reproducible on all three load paths.

| Page / blocks | Load→bind, normal / 4× CPU | Mounted→bind, normal / 4× CPU |
| --- | ---: | ---: |
| Binary / 1 | 4.5 / 19.3 | 1.9 / 8.2 |
| Binary / 200 | 95.3 / 365.0 | 18.9 / 71.6 |
| Binary / 1,000 | 444.2 / 1,764.9 | 89.7 / 410.6 |
| Legacy / 1 | 5.7 / 23.0 | 2.3 / 7.7 |
| Legacy / 200 | 88.8 / 350.4 | 17.8 / 68.1 |
| Legacy / 1,000 | 448.3 / 1,742.1 | 93.5 / 387.9 |

Normal mounted→bind ranges were 1.7–109.8 ms; throttled ranges 7.4–413.7 ms. Main's deterministic recovery matrix matches the pre-fix candidate, but no main/head browser-frequency comparison is claimed. No browser measurement instrumentation ships.

Startup validation: all 30 repeated full component-file runs passed (77 tests each; 2,310 test executions), after the deterministic regression was red before the fix. The saver files passed 148/148 tests, including unchanged healthy PUT transcripts. The large acceptance/transport run passed 25/25 tests over 9,000 sessions, with the existing 61 unobserved-overwrite residual count unchanged.

Final startup/retention validation on 8e31a3a5: the entire native server suite passed **2,253 tests / 9 skipped**, **170 files passed / 2 skipped**, with no failures or unhandled errors. The final large retention run passed **33/33**, including both later-restore neighbors; the 2,600-save flood results above remain unchanged.

### Round nine: documented retention trade-off and permission-aware startup

On a page with 50+ versions, two automatic captures within 45 seconds with a current-client save between retain the later preimage on head and the earlier on main; with an intervening restore, main retains V1+V2 and head V2+V3. This is the same count but a different state retained, so surplus eviction can lose a preimage main keeps (C5-RETENTION-TRADEOFF). The main-controlled test pins both histories and reloads; the 46-second variant requires VALUABLE1 and kills removal of the window bound.

The deliberate replace:true flood retains the rollback through save 2,119 on head versus 2,209 in the main control, unchanged since 830f7d30. Main has no replace:true: its control uses ordinary replacement writes. The favourable erase/retype and mirror flood results do not generalize to deliberate replacements.

Pre-bind layout edits now wait for confirmed write permission. A real image/database/embed-only editor adds a typing row before binding: a slow viewer makes zero PUTs and never enters save-failed; a slow writer saves that row once after permission resolves and makes no extra PUT on reopen. Ordinary post-bind optimistic edits retain their existing behavior. Pristine seed-only opening behavior is unchanged; the automatically added typing row is a genuine document change, and its one initial writer PUT is intentional.

Corrupt stored binary with object/string blocks is healed as a missing list. Binary, marker-only, explicit-replacement, server-checkpoint, delta store/HTTP and JSON revisioned/legacy writers are tested with durable reload. A JSON write following an absent-list heal materializes its accepted content so the durable result has readable binary.

| Additional conversion | Old → current expectation and reason |
| --- | --- |
| Round-seven F3 `survived[0]).toBe(1300)` | Unconditional exact 1,300 → exact only at the default 1,300 bound; large runs explore 2,600 and compare head retention against the measured main result. The head ≥ main assertion remains at both bounds. |

Round-nine validation: the entire native server suite passed **2,274 tests / 9 skipped**, **170 files passed / 2 skipped**, with no failures or unhandled errors. BlockPageDocument passed **15/15 full-file runs**, **83 tests per run (1,245 executions)**, zero failures. All saver files passed **148/148**; new server cases passed **21/21**. The window-bound mutation fails the 46-second assertion. Rebuilt viewer remains **1,942,405 bytes**, byte-identical. Types, lint and UI/server builds passed. The malformed-list cases were 18/18 red before fixing; the six real-editor permission cases were red before fixing.

### Round ten: release startup work without rebinding

Permission resolution now releases held pre-bind edits on the existing saver through a ref and an explicit release call. It does not tear down an ordinary typing debounce or flush a pristine JSON seed. The five typing/seed transcript tests pass against the extracted a8bcf677 component+saver control: continuous typing with permission at 150/300/1,000 ms yields one PUT at 3,600 ms; a pristine JSON seed makes no connected PUT and flushes once on departure, with none on reopen. The real text-less editor's added typing row still saves once after writer confirmation, and a resolved viewer makes no PUT.

A failed permission lookup holds only startup work, without leaving the global save-pending signal stuck true. If coarse canWrite remains true, teardown attempts that held work once, as main does; the server still refuses a real viewer. Ordinary post-bind edits keep the existing optimistic policy. No retry loop is added after departure.

Non-array block lists are discarded as unusable only when healing corrupt stored binary. Creation and JSON writes otherwise preserve object/string/number/null input as main does. Projection, JSON normalization and containment treat these values as no structured block content for comparison, rather than calling array methods. The non-corrupt matrix checks all four shapes, with/without binary, across twelve writer paths against the extracted main store, plus verbatim create/reload controls; the previous corrupt-binary healing tests stay in place.

Round-ten validation: the entire native server suite passed **2,374 tests / 9 skipped**, **170 files passed / 2 skipped**, with no failures or unhandled errors. BlockPageDocument passed **10/10 full-file runs**, **94 tests each (940 executions)**, zero failures; saver files **148/148**. New server matrix **100/100** (200 main/head cells); new UI plus prior real-editor permission cases **17/17**. Five N1 controls pass against extracted a8bcf677 component+saver, while all eleven new UI cases were red on 9aa34df4. Server red before: 55 failed / 45 passed. Types, lint and builds pass; viewer remains byte-identical at **1,942,405 bytes**.

### Round-ten final test correction

The pristine JSON seed teardown test raced asynchronous `projectBlockPageSnapshot`: the saver was bound and dispatched, but `onSave` could run after React's unmount `act` completed. Async seed hashing was not the cause. Seed and lookup-error teardown assertions now await `onSave`; no production code changed. Independent review checked unmount-before-bind across 24 cells and three revisions: no PUT main makes was lost, and legacy pre-bind typing improved over main.

C5-PERMISSION-REGRANT remains: typing at 1,000 ms, revoke at 1,200 ms, regrant at 2,500 ms without more typing leaves the edit unsaved while displaying saved (main saves). Present since a8bcf677; production requires a DataClient swap mid-mount, effectively nobody in normal use. The named known-violation test retains the local text and reloads the unchanged durable snapshot.

Final follow-up validation: **20/20 isolated seed runs (40 case executions)** and **10/10 full-file runs (95 tests each, 950 executions)**, zero failures. No production changes; the full server suite was not repeated for this test/docs-only follow-up.
