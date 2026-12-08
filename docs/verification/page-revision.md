# Card R: revisioned page writes

Base: `a99c1acbf0a8d1f6a4031e47410494e11d35c210`. This card closes the original C5-JSON, C5-OBSERVATION, C5-DEPART-ORDER, C5-DEPART-PEER, W6 and W6-cold traces. It does not claim general collaboration correctness.

## Durable boundary

Migration `0032_page_revision` backfills `rev` and `content_epoch` to one. A database trigger increments the safe-integer revision for every changed page row, including metadata, imports, restore, ledger and optional persister writes; a true SQL no-op keeps its revision. Read/write responses and page events expose the revision. Clients order content by revision; timestamps remain the old-server fallback. A delayed load cannot lower an event's watermark.

An existing page's binary PUT locks the row, decodes both documents, unions compatible Yjs history, and regenerates JSON. Both departure orders preserve insertions and deletion sets. The response includes the merged binary so the editor observes everything now durable, including state absent from its capture. A first save uses an advisory lock and reread because `FOR UPDATE` cannot lock an absent row. Permission/trash checks precede the merge; rejected writes do not change the row or its revision.

JSON writes carrying `expectedRev` use CAS. On mismatch the typed 409 includes the current page and reason. `modifyPage` rereads and reapplies intent at most twice; it never retries foreign-history errors. Legacy JSON writes remain accepted by default and patch the stored Y.Doc, so live clients see their additions and deletions. Unchanged table/canvas subtrees are untouched; changed ones are reseeded as individual blocks. Client projection round-trips sorted table rows/cells, spans and both canvas pressure modes. Existing server projection gaps (row order and pointArity) belong to `fix/server-projection-parity`; the tests explicitly retain those gaps pending that worker. Because union now regenerates JSON in default mode too, merge this card together with that projection correction.

Restore/import/explicit `replace: true` reseed history and stamp `contentEpoch` with the resulting revision. Explicit replacement of an existing page requires its current `expectedRev`. Pre-epoch captures from revision-aware clients are refused; foreign/corrupt binary updates are refused rather than unioned into duplicate content. An unreadable stored binary is opened from JSON and its first save requests an explicit revision-checked reseed. A clean open editor adopts an EditorJS-only replacement; unsaved typing is retained behind the conflict state.

## Seeds and compatibility

JSON-only blockdoc seeds hash page id, revision and canonical JSON with SHA-256. A 52-bit prefix plus 2^32 places seed client IDs outside normal Yjs random uint32 user IDs; the full hash detects truncated-ID collisions. Missing block/cell IDs and alias writes are deterministic. Independent module instances are tested across the block catalogue, nested blocks, table generated IDs, canvas pressure and #464 aliases. Two builds must encode identical bytes or the page uses the explicit foreign-history fallback. Edits resume under a fresh random user ID; undo and awareness retain their usual identity. An artificially colliding live ID is reassigned by Yjs on update integration.

Seed-only foreign conflicts adopt the server document silently (response, page event or durable lookup prompted by a foreign relay root). Unsaved user changes are never discarded: automatic saves stop and the four locales show a conflict with copy-before-reload recovery. This is C5-SEED-CONFLICT, mixed old/new builds or different JSON bases/revisions; automatic rebase is not implemented.

`packages/server/scripts/record-revision-main.mts` executes main's store and migrations from `git show`, removes its temporary files, and generates `revision-main-seeds.json`. In both commit orders, main without relay retains only the last writer's typing; with mutual relay it retains both strings in two duplicate blocks. Its EditorJS restore control confirms that the revision-less old capture replaces the restored page. No main implementation is vendored.

The opt-in `PageStore` constructor flag `requireJsonRevision` defaults off. When on, it refuses revision-less JSON edits over binary state and revision-less binary captures after an EditorJS-only replacement. This closes C5-JSON-LEGACY's stale omission and C5-EDITORJS-LEGACY, but not changed table/canvas subtree concurrency. A separate C5-EDITORJS-WRITE covers an ordinary revision-less EditorJS-only PUT over binary content: accepted as a visible replacement, exact prior binary captured with forced version history, and strict mode refuses it. Main performs the same overwrite, but its 45-second history coalescing can omit the exact replaced version (confirmed by the committed main control); the new history and live conflict behavior improve that case. Older clients still work at the accepted compatibility boundary; newer clients against old servers omit unavailable revisions and retain timestamp ordering. Migration rollback must retain the columns/trigger until every new binary is removed; deleting them while new code runs breaks reads/writes. Returning to an old server loses union/CAS semantics even if the columns remain.

## Shipped callers

- MCP direct writes: `append_to_page`, `append_blocks`, `update_block`, `update_block_props`, `delete_block`, `move_block`, `insert_blocks`, `set_kit_value`, `delete_row`, and the shared form-configuration writer now use `modifyPage`.
- SDK `importAssets` rereads/reapplies placeholder replacement, reusing uploaded assets; `modifyPage` is exported for other callers. `appendTextToSnapshot` / `appendBlocksToSnapshot` are pure transformations, used inside these retries. SDK imports/templates/sample creation create new pages and need no base token.
- UI artifact asset replacement uses `modifyPage`; stored-page Yjs edit/review helpers send the base revision and retry against the latest page. The main editor sends its observed revision and adopts the merged response. The exported, currently unused opaque `usePagePersistence` hook sends its loaded revision but cannot reapply an unknown edit operation: its caller receives the conflict.
- MCP generic append/insert/props/delete/move operations can change tables/canvas; `delete_row` changes an in-page table. SDK block helpers accept both types. No special canvas mutation tool exists. A changed table/canvas block loses only unconfirmed edits inside the replaced subtree; a test preserves concurrent outside text.
- AI agent existing-page edits propose review operations; its direct writes create new JSON blockdoc pages. Navigation's blank-page creation still emits EditorJS-only snapshots; duplication preserves a legacy source, SDK append preserves an existing legacy page, and old version/backup restore/import can supply EditorJS-only content. These are the surfaces behind C5-EDITORJS-LEGACY. Existing-page EditorJS-only writes can come from MCP `append_to_page` (now `modifyPage`/expectedRev), consumers of SDK `appendTextToSnapshot` (pure transform; shipped MCP consumer supplies expectedRev), and the exported unused `usePagePersistence` hook (now expectedRev). New-page creation/duplication has no base revision. Restore/import are explicit privileged replacements; raw SDK `savePage` leaves the caller responsible for its optional token.
- Mirror import intent/CAS integration (M1), optional persister cache lifecycle/deadlock findings (C3/C6/M6/W8-CHECKPOINT) remain outside this card. Their durable row writes nevertheless increment revisions. An importer can use `expectedRev` and explicit `replace` with the revision it actually read.

## Converted tests and controls

| Test | Old expectation → new expectation |
| --- | --- |
| `ConnectedPageDocument.c5.test.tsx`, equal and older timestamps | Distinct snapshot suppressed → higher revision adopted; repeated revision ignored. |
| `BlockPageDocument.test.tsx`, C5-JSON | Stale tool snapshot loses user edit, next key loses tool block → stale base refused, reread/reapply preserves both on reload and next key. |
| `saver.lifecycle.test.ts`, C5-DEPART-ORDER | Older own PUT erases departure edit → real union retains it. |
| `saver.repair.test.ts`, C5-DEPART-ORDER | Older capture erases parallel repair → real union retains it. |
| `saver.lifecycle.test.ts`, C5-DEPART-PEER | Departed capture erases peer edit → union retains peer edit. |
| `writeHttp.conformance.test.ts`, W6 | No rev, expectedRev ignored → rev returned, stale JSON base gets 409/current page. |
| `collabPersist.conformance.test.ts`, ordinary VER-3 W6-cold | Evicted checkpoint lost to history-less stale capture → capture refused, persisted-only reload retains checkpoint; original fake replacement remains a failing-invariant mutation probe. |

No saver golden timing entries change. Main-generated seed fixture is new. The ordinary W6-cold conversion was explicitly approved; it was introduced in VER-3 `0da201cd`.

Baseline reproduction: six C5 KNOWN tests passed (52 skipped); W6 KNOWN test passed (two skipped). Desired observation assertions failed twice before revision gating; departure assertions failed three times before union; new metadata assertions failed twice before the migration; binary union assertions failed twice before merge; foreign-seed response assertions failed twice before adoption. Ordinary EditorJS replacement failed its strict/history assertions before the visible replacement branch; the new branch passes and restores the exact captured binary. The converted JSON/W6 scenarios were first reproduced as green KNOWN tests; their desired assertions were installed with the production change, not claimed as separate red-first runs. Additional red/green pairs: EditorJS event adoption 2 failed → 2 passed, stale initial-read watermark 1 failed → passed, corrupt stored binary reseed 2 failed → passed.

## Bounds and measurements

Real-store races pause after the locking read, submit the other transaction while the lock is held, and force both orders. Reloads create new documents from database bytes. Binary corpus includes inserts, text deletions and block deletions. The reference is independent CRDT integration; the old snapshot-replacement alternative remains the differential control.

| Probe | Default | Large |
| --- | --- | --- |
| PGlite random sessions / forced orders | 30 / 60 | 300 / 600 |
| Union losses | 0 | 0 |
| Replacement-control losses | 58 | 590 |
| 5,000 blocks + 2,000 history edits, transaction/merge/projection cost (non-gating) | 164 ms | 153 ms |
| Stale replacement / union / latest full binary | 435,996 / 481,881 / 481,881 bytes | same |

The committed cost probe fixes its Yjs client ID so varint widths and binary sizes are repeatable across backends. The size increase over the stale capture is retained history, not a second copy of the document. PostgreSQL runs the same corpus and non-gating benchmark in `pageRevision.pg.ts`, using separate connections for overlapping transactions; no local PostgreSQL is available. The CI convergence job also runs the large PGlite corpus. CI results belong in the PR after completion.

Targeted local runs: 147 UI tests (13 files), 36 server revision/content/HTTP/persister tests (four files), seven model tests; 61 SDK tests, 20 trash/token gate tests, MCP blocks 80, tables 54, forms 40 and page tools 17 checks. The model exhausts 3,203 states / 6,690 transitions and retains the last-writer-wins mutation. Lean follow-up: `revision` and `generation` enter the state; compatible checkpoints union, replacement increments generation, and stale-generation checkpoints are refused. New properties are Rmerge and Rmonotonic; existing C3 policy failures are unchanged.

The older saver acceptance corpus still models legacy transport; it checks that this card did not alter normal timer/retry behavior. Server union races and the converted departure tests supply the new durable-boundary evidence. Viewer baseline is 1,942,405 raw bytes, SHA-256 `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4`; the required outcome is exact equality, not merely staying under budget.


## CI follow-up

The first manual hook run passed verify 101 and SDK 608 plus MCP, but UI reported 3,628 passed / one failure / five skipped. The converted C5-JSON test had a real-time debounce wait and could edit before the saver binding was ready. It now waits for the binding, advances a fake clock, and awaits a database-commit latch; neither save leg nor the quiet interval depends on wall time.

The first PostgreSQL run passed the new revision corpus and measured 357 ms for the fixed-ID 5,000-block probe (435,996 / 481,881 / 481,881 bytes). One existing trash/import race failed because its exact SELECT matcher omitted the added revision columns, so the intended read pause never happened. Only that matcher changed; its conflict-copy assertions remain intact.

M6 is narrowed rather than declared closed. The original foreign-binary import survives all three existing schedules; the same old replacement expectation remains a mutation probe. JSON-only mirror imports still lose to a later live checkpoint (two of three schedules). A new shared PGlite/PostgreSQL helper forces both commit orders inside transactions and reloads from stored state for both payload forms. A refused foreign checkpoint remains dirty and retries at the normal debounce (1 second in production), logging errors indefinitely while that history remains cached. The persister does not itself send a conflict state; a client that separately observes the foreign snapshot or receives a save 409 follows the editor conflict/adoption rule. No persister recovery redesign was added.
