# C1 move loss differential (round 6)

Run `node packages/ui/scripts/c1MoveDifferential.mjs`. It extracts actual `origin/main` sources alongside head and removes the temporary sources after the run. The committed baseline is `c8c9a83da4dc8d70078c6c1693e0ba4c8fdba7b3`; `OPENBOOK_C1_BASELINE` pins another commit, `OPENBOOK_C1_SEEDS` selects a smaller corpus, and `OPENBOOK_C1_SEED` diagnoses/minimizes one seed.

The main corpus uses 3,000 seeds each with and without deletes, fixed IDs, 2–4 replicas, partial delivery, three quiescence phases, all five move kinds, nested toggles, columns and table row moves. Another 300 seeds per variant replace the movers with observers and advance fallback timers. Every checkpoint inspects all replicas and binary reloads. For every head move/drop exception, the harness replays the same operation against main on the identical pre-operation binary document; a main-success/head-throw fails the test. Separately, 300 generated concurrent row/column-insertion documents exercise seven API forms (single/multi move, indent/outdent, side-drop, row/column move): 2,100 same-document comparisons, including synthetic void cells and nested tables. No head-only exceptions remain in these bounds.

Independent block/text witnesses, physical ancestry and clone edges track losses. Explicit deletion cancels only its physical branch obligation, never a sibling clone’s obligation. A differential loss requires the other implementation actually to preserve the witness at the same checkpoint. Classification is asserted for head-only losses, not reverse losses.

| Deletes | Fallback | Seeds | Head loses / main keeps | Main loses / head keeps | Error seeds |
|---|---|---:|---:|---:|---:|
| False | False | 3000 | 78 | 237 | 37 |
| True | False | 3000 | 62 | 209 | 49 |
| False | True | 300 | 10 | 21 | 2 |
| True | True | 300 | 5 | 15 | 6 |

Fallback emitted **581 timer-window repair transactions**. Error seeds retain baseline failures and head failures that main also produces on the identical document; they are not reported as successful operations. Zero head-only projection omissions, unclassified losses or same-document throw regressions. This is bounded evidence, not an unbounded proof.

The mechanism remains: head initially addresses the lowest-client copy where main addresses the first copy in document order, feeding losses main already has. Original-holder reclamation and online aliases define later addressing. The baseline probes demonstrate each underlying mechanism; no new underlying loss mechanism was found.

Every classification requires positive evidence:

- **Move versus unseen content:** captured mover-source and clone snapshots both lack the token. The test-only `c1CloneTrace` transform captures each physical source at serialization and records its actual created clone, including intermediate clones later re-cloned during the same operation. These are not witness-based guesses or operation-start snapshots. A move deletion alone is insufficient. A mutation that drops a visible text token in a container clone must be **unclassified**, even when another peer moves an unseen source, explicitly deletes the original, or preserves the witness in another visible copy. All four mutation cases pass only when the classifier rejects them. A 30-schedule comparison checks that instrumentation leaves model results unchanged.
- **Pruned column insertion:** a newly inserted physical node has an ancestor normalized by another peer; every non-layout descendant visible to that peer survived locally.
- **Explicit deletion:** `removeBlock` actually deleted the lineage/ancestor, with priority over unseen-content classification.
- **Move into descendant:** an actual move destination lies inside its source, and the operation deletes the lost lineage/ancestor.
- **Empty layout:** a layout witness disappears while all locally visible non-layout descendants survive. This has priority over pruned-column insertion (seed 635).
- **ID routing:** actual operands/top-most selection differ on a causal event in either implementation. Include main's rescue path, not only head's deletion path; do not count unused generated target arguments. This fixes seeds 301 and 647 and retains seed 91's second multi operand. Seed 1782 with deletes is explicit-delete routing; seed 273 is pruned-column insertion.
- Anything matching none is **unclassified** and fails. Raw-live witnesses absent from the projection are separately reported as projection omissions.

The new throw invariant exposed seed 2380. Deletion-minimal trace: B multi(T,b → root@3); C outdent(x); B side(r,U,left); sync; B side(T,U,left). Target U has two copies: main routes outside T, head routes inside T's columns. The attempted deletion destroys the destination array. Head now refuses this ambiguous cyclic side-drop before deleting anything. The guard applies when source or destination has same-ID copies; pre-existing no-conflict descendant behavior stays unchanged.

| Head-only classification | Witness/checkpoint records |
|---|---:|
| ID routing -> empty-layout normalization | 39 |
| ID routing -> move versus unseen content | 79 |
| ID routing -> insert into concurrently pruned column | 133 |
| insert into concurrently pruned column | 7 |
| empty-layout normalization | 19 |
| move versus unseen content | 3 |
| ID routing -> move into descendant | 8 |
| ID routing -> explicit delete of an unseen branch | 24 |

The JSON records every seed and a single-event-deletion-minimal trace per class, preserving all three checkpoints (not globally shortest). P is a zero-based peer; multi includes b, or c when the first ID is b; a null side target means b.

- **ID routing -> empty-layout normalization**, seed 91 (2 replicas): P0 multi(r,R,@0); P1 move(b,U,@1); P0 move(r,L,@2); sync; P0 multi(U,U,@3); sync; sync.
- **ID routing -> move versus unseen content**, seed 91 (2 replicas): P0 multi(r,R,@0); P1 move(b,U,@1); sync; P1 type(b,None,@1); P0 multi(U,U,@3); sync; sync.
- **ID routing -> insert into concurrently pruned column**, seed 142 (2 replicas): P1 multi(a,None,@3); P0 multi(y,R,@2); sync; P0 side(T,None,@3); P1 side(l,R,@0); sync; sync.
- **insert into concurrently pruned column**, seed 273 (4 replicas): P2 outdent(x,L,@1); P0 move(y,L,@0); sync; P1 side(y,U,@1); sync; P2 multi(l,T,@0); P0 multi(b,L,@0); sync.
- **empty-layout normalization**, seed 273 (4 replicas): P2 outdent(x,L,@1); P0 move(y,L,@0); sync; P1 side(y,U,@1); sync; P2 multi(l,T,@0); sync.
- **move versus unseen content**, seed 1382 (3 replicas): P2 multi(U,L,@1); P0 side(a,U,@1); sync; P2 indent(b,None,@1); sync; P2 type(b,T,@2); P1 move(b,L,@2); P2 outdent(x,U,@0); sync.
- **ID routing -> move into descendant**, seed 2843 (4 replicas): P2 outdent(x,None,@2); P1 side(b,U,@0); sync; P0 move(b,U,@2); sync; P3 side(U,None,@1); P3 side(T,None,@0); sync.
- **ID routing -> explicit delete of an unseen branch**, seed 83 (2 replicas): P0 type(y,None,@0); P1 side(T,None,@0); P0 move(T,L,@3); sync; P0 delete(U,U,@1); sync; sync.

Main findings remain report-only: the reviewer’s 4/3,000 empty-document seeds and seed 1169 `dropBeside(a,c2)` Length exceeded. The two offline C1-ID-STABILITY limits remain pinned unchanged.
