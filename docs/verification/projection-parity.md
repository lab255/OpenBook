# Server/client projection parity (Card P)

Baseline: `a99c1acb` (all wave-one fixes landed). The server had a defensive, local port of the UI serializer to avoid a server dependency on React/UI. That copy omitted the editor's table render-order/span projection and canvas JSON codec. The SDK previously supplied identity resolution and snapshot table ordering, but no complete Yjs document projection.

The new headless SDK `projectBlockDocument` receives structural Yjs type predicates, so it introduces no Yjs dependency or second Yjs instance. Server `docToBlocksJSON` delegates to it; editor `docToJSON` uses it for resolved, table and canvas documents. The editor retains its checked fast path for ordinary unique documents and its existing registered property codecs. The shared projector resolves identities once, materializes JSON properties, orders table rows/columns, trims trailing gaps, creates internal void placeholders, and contracts effective spans around occupied cells. Canvas shapes get the existing JSON-only `pointArity` discriminator; binary state is untouched. Malformed facets retain the server's skip/degrade policy. Canonical reads never call identity repair.

The independent editor block serializer remains used by individual block/render/clone operations. The differential compares it as well as actual extracted main's editor serializer against the shared document projector, so calling the same helper on both sides cannot make the test vacuous. The shipped standalone viewer continues to use its existing folded implementation.

## Evidence

- Main: `vitest run src/blockProjection.conformance.test.ts` — **1 file, 7 tests passed**, asserting the known defects.
- Converted invariants against main — **5 failed, 2 passed**. Same scenarios, operation pairs, bounds and persisted reloads.
- Fixed projection plus adjacent `collabPersist.test.ts` — **2 files, 21 passed**.
- `node packages/server/scripts/projectionDifferential.mjs` — **3,000 documents, 6,000 forced delivery-order checks, all 48 catalogue types, 1,500 identity repairs**. Head server equals current client, independent current block serializer, and extracted-main client, using exact `JSON.stringify` comparison. Old server differs in all 6,000 cases: it remains a mutation probe. Seeded row/column reorders, concurrent row/column insertion and splits, toggle/table/row move clones with offline edits and aliases, nested containers, all arity/pressure combinations including inconsistent explicit tags, and fresh binary reloads are included. Every canonical projection checks zero update events and unchanged binary bytes.
- The malformed-facet test also compares client/server wire output, including a Y.Text embed; unsupported facets degrade independently instead of stopping projection.
- Real persister concurrent ingests are released from a shared load barrier in both dispatch orders, checkpointed through PageStore, and reloaded from persisted bytes only. **Both PGlite orders pass**; the identical helper runs in `projectionPersistence.pg.ts` in CI. Tests start with old unsorted/missing-arity JSON and show it regenerated on checkpoint.
- Adjacent server suites (including durable-delta routes and canonical read purity): **6 files, 44 passed**.
- Informational 5,000-block typing medians (main/head/unrepaired head): **0.575/0.635/0.712 ms**, no timing gate.
- Adjacent table/canvas/focus/export/ledger UI suites: **8 files, 203 tests passed**. Folded-viewer model: **9 files, 123 passed**.

Re-run the differential with `OPENBOOK_PROJECTION_MAIN=<sha>` to pin a baseline and `OPENBOOK_PROJECTION_SEEDS=<n>` to shorten diagnostics. Main sources are extracted side by side, then removed. The committed JSON records the exact baseline and counters. These are finite tests, not an unbounded proof.

## Converted tests

All four named declarations in `blockProjection.conformance.test.ts` retain their scenarios (five cases because canvas expands to two tests):

- Physical-versus-rendered row order: unequal server/client JSON → exact parity, including server binary reload.
- Every table-containing operation pair: table-order-only normalization → full parity over the same **378** schedules. The **486** non-table schedules remain unchanged.
- Constant/variable pressure readers: missing arity and quarantined variable stroke → preserved arity and identical reader scenes/diagnostics. Binary reload remains.
- Row/column moves and merge consumers: old physical header/Markdown/legacy table output → the editor's rendered order. Column moves, merges, MCP's already-sorted table view, and unrelated/cell-drift mutation checks remain.

No ordinary test or golden was weakened. The historical server projector in the differential retains the old wrong behavior as an executable mutation. No verification model encodes these representation gaps.

## Persisted pages and consumers

There is no bulk migration and no write on read. Old `blockdoc.blocks` remains old until a client save regenerates it from the binary, a durable `/updates/apply` merge runs `encodeServerBlockDoc`, or a **dirty** server persister checkpoint occurs. Opening a clean page, receiving a no-op delta or merely reading a projection does not necessarily save it. The persistence test pins regeneration at a real checkpoint.

JSON-only MCP block readers, SDK snapshot text/search consumers, and static HTML/Markdown/legacy export consumers can therefore still consume old ordering or missing arity until regeneration. MCP's `snapshotTableView` already sorts keyed rows/columns, so its table inspection does not acquire a new order change. The export sanitizer normally preserves ordinary islands byte-for-byte; it is not a bulk repair path for these old projections. A live editor or binary-aware viewer can reconstruct the intact data from the Yjs update.

A stroke absent only from rendered JSON remains recoverable from intact binary shapes/points. If a later JSON-only destructive rewrite actually omitted the shape and replaced its binary history, this patch cannot reconstruct those missing points; an older stored version/backup may be needed. No historical data recovery is claimed.

Exact bytes refer to the two projections of the **same Yjs state**. PostgreSQL/PGlite JSONB reorder object keys when storing JSON; the persistence tests compare exact pre-storage projection bytes and structural equality after JSONB round-trip, retaining array order.

## Build boundary and limits

Separate commit `24254730` moves `c1CloneTrace` and `viewerModelDifferential` into `packages/ui/vitest.config.js`. All **794** UI build files compared before/after relocation had identical SHA-256 hashes. The test query transforms still pass their mutation/differential tests. App builds do change for the subsequent functional projection fix; the plugin-only commit does not change them.

The complete fix adds **zero viewer bytes**: **1,942,405 bytes**, SHA-256 `60c516011e03c091f31156cb8105b5c83f794fe163165bb124c07f440691cab4`. Coordinate **10,030/10,086**, **56 bytes headroom**; no allowance or ledger changes.

Production changes are limited to the new SDK projector/export, server serializer delegation, and editor document-projection routing/fast-path validation. Covered entry points are document JSON, server snapshot encoding/digests, dirty checkpoint persistence, existing durable-delta route integration, binary reload, table export consumers, and canvas readers. Arbitrary external runtime property-codec implementations, bulk repair of old JSON-only pages, and unrelated known move/identity limits are not covered or changed.
