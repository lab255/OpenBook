# C1 move loss differential (round 3)

Run `node packages/ui/scripts/c1MoveDifferential.mjs` from the repository root. It extracts `origin/main`'s real model beside head, runs the same generated schedules through each, writes `c1-move-differential.json`, and removes the extracted source. Set `OPENBOOK_C1_BASELINE` to reproduce the recorded base, `891283e4451a97e34693b5cc89adfb9903612df7`. `OPENBOOK_C1_SEEDS` permits a smaller diagnostic run; the committed result uses 3,000 per variant.

The xorshift32 corpus has fixed initial block/client IDs and deterministic per-operation generated IDs, 2–4 replicas, three quiescence phases, eight operations per phase, partial delivery, all five move entry points, nested toggles, columns, table row moves, typing, and insertion or deletion. A partial frame is delivered only from its recorded sender. Both models receive identical schedules. Inapplicable operations retain the production no-op/error semantics; errors are recorded, not silently counted as successful operations.

The oracle tracks initial/inserted block witnesses and unique text-edit tokens, independently of repaired IDs. Physical insertion ancestry and clone edges identify the operation deleting a branch. Explicit deletion cancels the corresponding branch obligation. At **each corresponding quiescence checkpoint**, every replica is inspected and a fresh replica reloads its binary state. A head-only loss requires the baseline actually to contain that token on every replica at that checkpoint; an edit never made on baseline is not counted as something baseline kept. Loss records are per token/checkpoint; seed counts count each schedule once. Separate regular fuzz/generated tests check every raw live copy's identity/content against the projection and client/server parity.

| Variant | Head loses / main keeps seeds | Main loses / head keeps seeds | Seeds with any operation error |
|---|---:|---:|---:|
| No deletes | 84 | 236 | 37 |
| With deletes | 65 | 198 | 51 |

Every head-only loss is classified mechanically from physical deletion/clone ancestry, synchronous token disappearance, and the main/head target lineage chosen at each operation:

| Classification | Token/checkpoint records |
|---|---:|
| Clone/delete move-versus-edit | 93 |
| Different ID target followed by existing clone/delete loss | 115 |
| Existing move-into-descendant loss | 51 |
| Existing empty-layout normalization | 63 |
| Projection omission / unclassified | 0 / 0 |

No new underlying loss mechanism was found. Changed ID routing does change which schedules encounter existing losses. A separate executable test against the extracted baseline proves the three underlying mechanisms: offline typing concurrent with clone/delete is lost; `dropBeside(T, x)` where `x` is inside `T` deletes that subtree; moving both children out of columns removes the empty layout. These are findings, not repaired in this card. The script asserts that unclassified head-only losses are zero. It retains errors from both versions, including operations on structures removed by earlier concurrent moves.

The JSON records every seed/loss and one **single-event-deletion-minimal** trace per classification, keeping all three checkpoint events. This is not a claim of globally shortest traces. Its `selectedMain`/`selectedHead` fields identify chosen physical lineages. Readable examples below use zero-based peers and `sync` for a quiescence phase; omitted empty final phases remain in the JSON. `multi(id,target,index)` also moves `b` (or `c` when `id=b`), exactly as in the generator.

- **Move-versus-edit, seed 91:** P0 multi(r,R,0); P1 move(b,U,1); sync; P1 type(b); P0 multi(U,U,3); sync. The edit was made in a branch another peer clones/deletes without seeing it.
- **ID routing then clone/delete, seed 91:** the preceding trace, then P0 outdent(x); sync. The final checkpoint records the different target lineage and ensuing branch deletion; the earlier checkpoint also records the underlying move/edit loss.
- **Move into descendant, seed 110 (four replicas):** P1 multi(b,U,2); sync; P2 multi(r,L,3); P0 multi(T,root,0); sync; P1 dropBeside(T,b,right); sync. `b` resolves inside `T` on head. Main's first-match target differs.
- **Empty-layout normalization, seed 91:** P0 multi(r,R,0); P1 move(b,U,1); P0 move(r,L,2); sync; P0 multi(U,U,3); sync. The previous ambiguous-ID first match and the new canonical target leave different empty layouts. Only the layout witnesses P/L/R are assigned this classification.

This bounded corpus does not establish that future schedules cannot expose another mechanism. Main review findings (4/3,000 empty documents and seed 1169 `dropBeside(a,c2)` throwing “Length exceeded!”) are separately recorded, not claims that this different corpus reproduces the same counts/seeds.
