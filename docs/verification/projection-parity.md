# Server/client projection parity (Card P)

Baseline: `a99c1acb`, including #464. The server maintained a defensive copy of the UI serializer to avoid depending on React/UI. It omitted rendered table order/spans and returned **live Y.Map properties** for canvas. Consequently main's `snapshotBlocks`/`stableStringify` recurses into cycles: **any canvas, even empty, crashes ingest and /updates/apply with RangeError**. These server paths could never have persisted the previously claimed missing-arity canvas snapshot. Client-generated canvas snapshots were saveable. The change makes canvas pages server-processable; it does not recover a hypothetical old server-written canvas state.

## Design and contract

The headless SDK `projectBlockDocument` receives structural Yjs predicates (no new dependency). Server `docToBlocksJSON` delegates to it; editor `docToJSON` uses it for resolved, table and canvas documents, retaining its ordinary-document fast path and registered property codecs. Identity resolution runs once. Properties become plain JSON; tables use rendered row/column order, internal void slots and effective spans; canvas shapes receive the existing JSON `pointArity` discriminator. Reads never repair identities, migrate tables or mutate the canonical document. Malformed facets retain the skip/degrade policy.

Equality means **canonical, key-sorted JSON**, retaining array order. Exact serialization equality only holds within one Y.Doc instance: object insertion order can differ after binary reload or delivery reordering (also on main), and JSONB reorders keys. The committed differential now sorts object keys explicitly on every leg. Binary state is compared byte-for-byte only before/after a pure read of the same instance.

The independent UI block serializer remains used for render/clone operations. The standalone viewer retains its existing folded implementation.

## First touch after upgrade

There is no bulk migration or write on read. `PageStore.upsertPageTx` silently refreshes old table JSON before change detection, **only if it equals the old physical projection of its own stored binary**. The SDK's physical-table option exists solely for this recognition. Arbitrary JSON/binary disagreement is not silently overwritten. If refresh is needed, the store locks and rereads the current row, rechecks the predicate, and updates only JSON; binary bytes, updatedAt, mtimes, authors and history are retained. Incoming old-format snapshots are normalized by the same predicate. This applies to ordinary saves, durable deltas and server checkpoints.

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

Independent review's informational medians on 5,000 blocks (ms, main → head): server ordinary **2.69 → 2.31**; server with 400-row table and 300 strokes **5.33 → 7.21**; client ordinary **2.13 → 2.57**; client large table **8.87 → 4.72**. These are projection costs, not end-to-end saves; the first-touch recognition also decodes stored table binaries on the write path. No timing gate is added.

The unchanged UI 80-schedule three-replica test hit **5,261 ms** in #468 CI job 147556092383 (5,000-ms default); #470's green job recorded 3,388 ms. Its explicit timeout is now **30,000 ms**, over 4× measured CI duration, assertions untouched. A local single-test comparison against frozen main (which includes #464) measured **1,205 ms main / 1,109 ms head**; no slowdown observed in that sample, not a performance guarantee.

Separate commit `24254730` relocated the two test-only plugins into vitest config: all **794** UI build files were hash-identical before/after relocation. The complete fix still adds **zero viewer bytes**: **1,942,405 bytes**, SHA-256 `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4`; coordinate **10,030/10,086**, **56 bytes headroom**, unchanged ledger/allowance.

Finite generated tests are evidence, not an unbounded proof. No bulk migration, arbitrary third-party codec equivalence, unrelated move/identity repair or notification redesign is included.
