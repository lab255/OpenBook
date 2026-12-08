# Server/client projection parity (Card P)

Baseline: `a99c1acb`, including #464. The server maintained a defensive copy of the UI serializer to avoid depending on React/UI. It omitted rendered table order/spans and returned **live Y.Map properties** for canvas. Consequently main's `snapshotBlocks`/`stableStringify` recurses into cycles: **any canvas, even empty, crashes ingest and /updates/apply with RangeError**. These server paths could never have persisted the previously claimed missing-arity canvas snapshot. Client-generated canvas snapshots were saveable. The change makes canvas pages server-processable; it does not recover a hypothetical old server-written canvas state.

## Design and contract

The headless SDK `projectBlockDocument` receives structural Yjs predicates (no new dependency). Server `docToBlocksJSON` delegates to it; editor `docToJSON` uses it for resolved, table and canvas documents, retaining its ordinary-document fast path and registered property codecs. Identity resolution runs once. Properties become plain JSON; tables use rendered row/column order, internal void slots and effective spans; canvas shapes receive the existing JSON `pointArity` discriminator. Reads never repair identities, migrate tables or mutate the canonical document. Malformed facets retain the skip/degrade policy.

Equality means **canonical, key-sorted JSON**, retaining array order. Exact serialization equality only holds within one Y.Doc instance: object insertion order can differ after binary reload or delivery reordering (also on main), and JSONB reorders keys. The committed differential now sorts object keys explicitly on every leg. Binary state is compared byte-for-byte only before/after a pure read of the same instance.

The independent UI block serializer remains used for render/clone operations. The standalone viewer retains its existing folded implementation.

## First touch after upgrade

There is no bulk migration or write on read. `PageStore.upsertPageTx` silently refreshes old table JSON before change detection, **only if it equals the old physical projection of its own stored binary**. The SDK's physical-table option exists solely for this recognition. A JSON-only gate now first compares each table against the existing rendered-table layout function (order, effective spans, gaps, loose cells and deleted columns), using shallow field/reference comparisons rather than serializing unrelated text. It also detects missing canvas arity on mixed table/canvas pages. The binary equality check remains the only authority to rewrite. The gate is self-contained in `projectionRefresh.ts`; there is no schema/marker change or further store wiring change for #471 to carry. Arbitrary JSON/binary disagreement is not silently overwritten. If refresh is needed, the store locks and rereads the current row, rechecks the predicate, and updates only JSON; binary bytes, updatedAt, mtimes, authors and history are retained. Incoming old-format snapshots are normalized by the same predicate. This applies to ordinary saves, durable deltas and server checkpoints.

First-touch tests use actual extracted-main table JSON, explicitly installed as pre-upgrade state. A no-op `/updates/apply` or checkpoint corrects JSON without a timestamp bump, version entry or attribution change. An unrelated paragraph edit changes only that paragraph; a real table edit stamps the table normally. Two overlapping delta requests are held at a row-lock barrier in both orders, then reloaded from durable bytes. The identical suite runs on PGlite and PostgreSQL.

One mirror rewrite is necessary to correct old table order; a second no-op writes zero page files. Existing route publish/list/search invalidation remains, including on genuine no-ops, per manager ruling: **W2-PUBLISH**, now documented for `/updates/apply` as well as PUT. The silent store refresh adds no notifications. JSON-only readers can still see old table order until first write. Opening a clean page or no-op ingest alone need not checkpoint. Client canvas snapshots are not historical server omissions; no recovery of destructively removed content is claimed.

## Shipped callers and unregistered codec

`BlockPageDocument` connects the incremental relay. HTTP `/updates` calls persister `ingest` only with `serverPersist:true` or truthy `OPENBOOK_SERVER_PERSIST` (default off). On main a canvas ingest logs an asynchronous failure. With a retained canonical canvas, a subsequent snapshot PUT can commit its client JSON and then return 500 when the merge finalizer crashes too (retained as an extracted-main mutation probe). The LocalDataClient relay does not construct this persister.

`saveStoredPageUpdate` uses `/updates/apply` whenever a stored binary and the DataClient method exist. Shipped callers are off-page AI proposal application (`aiBridge.applyToStoredPage`) and meeting-session writes while the page editor is unmounted. HttpClient calls the HTTP route; LocalDataClient calls the same PageStore merge directly. This does **not** require server-persist opt-in. On main either operation fails on a canvas page; HTTP returns 500, local propagates RangeError. The helper retries 409 only, so 500 has no snapshot fallback. Ordinary mounted-editor snapshot saves with server persistence disabled are a different path and remain functional.

Declared client change: projecting canvas without registering its codec now includes inferred arity 2/3, whereas main omitted it. `BlockPageDocument` registers reactive codecs at module load, and the viewer registers its canvas codec. Model-only entry points (`storedPageUpdate`, export sanitizer, direct model consumers) do not themselves guarantee registration; we do not claim all shipped imports always register first. The explicit unregistered-codec test pins this additive change. Arbitrary external property codecs remain outside the parity guarantee.

## Evidence and retained probes

- Main violation suite: 7 passed while asserting defects; converted against main: **5 failed, 2 passed**. Fixed suite: all 7 pass.
- Four converted declarations, same bounds/reloads: rendered table order; all table-containing operation pairs (**378** schedules); constant/variable canvas readers (two cases); row/column moves and merge/export consumers. Wrong-order/omitted-arity expectations become rendered order and matching reader scenes. The **486** non-table schedules remain. `blockSequences.conformance` now compares full projections on all **3,780** schedules without table normalization.
- Differential: **3,000 documents, 6,000 delivery-order checks, 48 types, 1,500 identity repairs**, including nested blocks, table/row/toggle move copies, offline edits, table splits/row/column operations, all arity/pressure combinations, malformed facets and persisted-only reloads. Zero mismatches to current client, independent block serializer and frozen main client; **6,000 old-server mismatches**. Projection emits zero Yjs updates.
- Frozen main model text and server implementation are committed under server testUtils, with provenance; CI always runs both references. The test-only Vite transform loads the unmodified main model in its original import context. Default `node packages/server/scripts/projectionDifferential.mjs` requires no git-history extraction. Set `OPENBOOK_PROJECTION_MAIN=<sha>` for an optional alternate extracted baseline and `OPENBOOK_PROJECTION_SEEDS=<n>` for diagnostics.
- Canvas mutation probes use the frozen main persister and substitute main encode into the real apply route: empty, arity-2, arity-3 and shapes all reproduce RangeError/HTTP 500; head ingest and apply pass and reload. Legitimate client-saved canvas/table snapshots also run concurrent ingests at a shared base-load barrier in both orders.
- Upgrade regression initially failed four metadata assertions (no-op/unrelated edits on apply/checkpoint); final persistence suite has **15 passing tests**, mirrored on PostgreSQL. Adjacent persister/route suites: **40** passing tests. Authors/version/projection/sequences suites: **39** passing tests.
- Removing both test plugins now fails both dedicated assertions; with plugins present both pass. The folded-viewer check still runs 300 fuzz documents. No ordinary contract is weakened.

## Performance and build boundary

Independent review's informational medians on 5,000 blocks (ms, main → head): server ordinary **2.69 → 2.31**; server with 400-row table and 300 strokes **5.33 → 7.21**; client ordinary **2.13 → 2.57**; client large table **8.87 → 4.72**. These are projection costs, not end-to-end saves. Correction to the original wording: at `21ccd2c5`, refresh recognition decoded the binary and projected the document on **every write** containing a table, for both prior and incoming snapshots, not only first touch. The new JSON-only gate still runs on every write; already-correct pages skip binary decoding and whole-document projection. Noncanonical/ambiguous candidates still pay for the full safety check, including genuine JSON/binary divergences that cannot be silently refreshed. No timing gate is added.

The unchanged UI 80-schedule three-replica test hit **5,261 ms** in #468 CI job 147556092383 (5,000-ms default); #470's green job recorded 3,388 ms. Its explicit timeout is now **30,000 ms**, over 4× measured CI duration, assertions untouched. A local single-test comparison against frozen main (which includes #464) measured **1,205 ms main / 1,109 ms head**; no slowdown observed in that sample, not a performance guarantee.

Separate commit `24254730` relocated the two test-only plugins into vitest config: all **794** UI build files were hash-identical before/after relocation. The complete fix still adds **zero viewer bytes**: **1,942,405 bytes**, SHA-256 `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4`; coordinate **10,030/10,086**, **56 bytes headroom**, unchanged ledger/allowance.

Finite generated tests are evidence, not an unbounded proof. No bulk migration, arbitrary third-party codec equivalence, unrelated move/identity repair or notification redesign is included.


## Round 2: steady-state refresh cost

The zero-decode test failed against `21ccd2c5` (three calls to `Y.applyUpdate` for three checks of an already-correct page) and passes with the gate. The original safety check is unchanged behind it. A committed frozen ungated oracle compares **3,000 stored JSON/binary pairs**: **347 rewrites, 0 missed, 0 unsafe**, identical decisions and canonical results on every pair. The corpus includes correct/old keyed and legacy layouts, row/column moves, spans/gaps, concurrent row/column insertion, mixed table/canvas snapshots, JSON-only cell/paragraph/prop/order edits, extra blocks, deleted/reordered rows, and dropped/corrupt/newer/pending-dependency binaries. All 347 rewritten outputs are persisted through JSON serialization and checked again: no second rewrite. The reviewer's deleted 1,500-pair corpus could not be rerun; these are our own counts, as approved.

Run `pnpm --filter @book.dev/server exec vitest run src/projectionRefresh.test.ts` (also included in CI convergence). Existing concurrent first-touch tests and metadata/history assertions remain green on PGlite; the identical persistence suite remains in PostgreSQL CI.

The committed non-gating diagnostic `node packages/server/scripts/projectionRefreshBenchmark.mjs` loads actual main store/projector sources and the `21ccd2c5` store/refresh sources via test-only import queries, alongside head. It verifies source provenance, rotates all three variants on **one page/database in one process**, and sends real HTTP requests with a paragraph edit per sample. Shape: 4,699 paragraphs plus one 50×5 table (5,000 total nodes). Medians of 30 samples after six warmups:

| Implementation | Snapshot PUT | Durable apply | Refresh check |
| --- | ---: | ---: | ---: |
| main `a99c1acb` | 72.01 ms | 94.60 ms | absent |
| `21ccd2c5` | 128.36 ms | 150.69 ms | 28.437 ms |
| gated head | 72.63 ms | 95.19 ms | 0.218 ms |

The added steady-state refresh cost is about 0.22 ms per check (99.2% below the ungated check), with no binary decoding. Results and exact method are in `projection-refresh-cost.json`. Separate-process trial timings varied with machine load and were replaced by this interleaved comparison; these are local diagnostics, not CI timing gates. Viewer bytes remain unchanged.
