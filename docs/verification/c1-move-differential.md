# C1 move loss differential (round 4)

Run `node packages/ui/scripts/c1MoveDifferential.mjs`. It extracts the actual `origin/main` model beside head, runs identical schedules, writes this directory's JSON results and typing measurements, and removes its temporary sources. The recorded baseline is `891283e4451a97e34693b5cc89adfb9903612df7`; use `OPENBOOK_C1_BASELINE` to pin it. `OPENBOOK_C1_SEEDS` selects a smaller corpus; `OPENBOOK_C1_SEED` diagnoses one seed.

The main corpus has 3,000 seeds with deletes and 3,000 without: fixed initial IDs and per-operation generated IDs, 2–4 replicas, partial delivery, three quiescence phases, all five move operations, nested toggles, columns and table row moves. Another 300 seeds per variant replace the movers with new observers at the first checkpoint and advance real repair fallback timers through a fake clock. Both models receive identical schedules. Each checkpoint checks every replica and fresh binary reloads. The committed result records operation errors rather than treating them as successful operations.

The oracle uses independent block/text witnesses, physical insertion ancestry and clone edges. Explicit deletion cancels that branch's obligation. A differential loss requires the other model actually to contain the witness at the same checkpoint; a never-created edit is not counted as preserved. Classification is guaranteed for head-only losses, not asserted for reverse losses.

| Deletes | Departed movers / fallback | Seeds | Head loses / main keeps | Main loses / head keeps | Error seeds |
|---|---|---:|---:|---:|---:|
| False | False | 3000 | 79 | 234 | 37 |
| True | False | 3000 | 59 | 186 | 50 |
| False | True | 300 | 10 | 20 | 2 |
| True | True | 300 | 5 | 15 | 6 |

Observed **581 timer-window repair transactions** in the fallback corpus. Zero head-only projection omissions or unclassified losses. This is bounded evidence, not an unbounded proof.

The mechanism is plain: head initially addresses the lowest-client move copy, while main addresses the first in document order. That difference also changes `moveBlocks`' second operand and its top-most/ancestor filtering, feeding losses already present in main. Online alias retention and sole-survivor reclamation further define which physical copy an ID addresses. No new underlying loss mechanism was found; the extracted-main probe demonstrates move/edit loss, move into descendant, insertion into a concurrently pruned column, explicit delete/unseen edit, and empty-layout normalization.

Each classification now requires positive evidence:

- **Move versus unseen content:** a physical lineage/ancestor was actually cloned, and its captured clone snapshot lacks the lost witness. A move-caused deletion alone is insufficient.
- **Insertion into concurrently pruned column:** a newly inserted physical node lies under a column/layout normalized by another peer. Normalization requires every locally visible non-layout descendant witness to survive the operation.
- **Explicit delete:** an actual `removeBlock` operation deleted the physical lineage/ancestor. This precedes move/edit classification.
- **Move into descendant:** the operation's destination was inside its source, and the lost physical lineage/ancestor was deleted by that operation. Other copies may still have been visible locally.
- **Empty layout:** the layout witness disappeared while every locally visible non-layout descendant witness survived.
- **ID routing prefix:** actual source/target lineages or the multi-operation's top-most selection differ from baseline. Clone lineage records distinguish multiple same-ID children cloned by the same operation.
- Anything matching none is **unclassified**, and the test fails. Raw-live witnesses missing only in projection are separately labelled projection omissions.

The review regressions are explicit classifier checks: seed 91 includes the multi-operation's second operand/top-most routing; seed 1782 with deletes is explicit-delete routing; seed 273 is insertion into a concurrently pruned column. The large result is written through a temporary JSON file, so test-reporter output cannot corrupt it.

| Head-only classification | Witness/checkpoint records |
|---|---:|
| ID routing -> empty-layout normalization | 20 |
| ID routing -> move versus unseen content | 54 |
| ID routing -> insert into concurrently pruned column | 124 |
| insert into concurrently pruned column | 23 |
| empty-layout normalization | 32 |
| move versus unseen content | 27 |
| ID routing -> move into descendant | 36 |
| ID routing -> explicit delete of an unseen branch | 15 |

The JSON contains every seed and one single-event-deletion-minimal trace per class, retaining all three checkpoints. These are not claimed to be globally shortest traces. Each trace records selected main/head lineages and the positive causal predicate. In the compact traces below, P is a zero-based peer, `sync` is a checkpoint, `multi` also includes `b` (or `c` if the primary ID is `b`), and side-drop targets `b` when target is null.

- **ID routing -> empty-layout normalization**, seed 91 (2 replicas): P0 multi(r,R,@0); P1 move(b,U,@1); P0 move(r,L,@2); sync; P0 multi(U,U,@3); sync; sync.
- **ID routing -> move versus unseen content**, seed 91 (2 replicas): P0 multi(r,R,@0); P1 move(b,U,@1); sync; P1 type(b,root,@1); P0 multi(U,U,@3); sync; sync.
- **ID routing -> insert into concurrently pruned column**, seed 142 (2 replicas): P1 multi(a,root,@3); P0 multi(y,R,@2); sync; P0 side(T,root,@3); P1 side(l,R,@0); sync; sync.
- **insert into concurrently pruned column**, seed 273 (4 replicas): P2 outdent(x,L,@1); P0 move(y,L,@0); sync; P1 side(y,U,@1); sync; P2 multi(l,T,@0); P0 multi(b,L,@0); sync.
- **empty-layout normalization**, seed 273 (4 replicas): P2 outdent(x,L,@1); P0 move(y,L,@0); sync; P1 side(y,U,@1); sync; P2 multi(l,T,@0); sync.
- **move versus unseen content**, seed 295 (4 replicas): P1 side(U,root,@2); P3 side(c,T,@1); sync; P0 type(U,T,@1); P1 multi(a,T,@0); sync; sync.
- **ID routing -> move into descendant**, seed 1098 (4 replicas): P1 move(T,root,@2); P1 multi(y,U,@2); P3 side(U,T,@1); sync; P1 side(T,root,@1); sync; sync.
- **ID routing -> explicit delete of an unseen branch**, seed 83 (2 replicas): P0 type(y,root,@0); P1 side(T,root,@0); P0 move(T,L,@3); sync; P0 delete(U,U,@1); sync; sync.

Round-three counts were 84/65 head-only and 236/198 reverse; the new counts reflect the explicit survivor/alias rules, complete operand tracking, physical lineage evidence and corrected classification—not a claim to reproduce the reviewer's throwaway corpus. Main findings (4/3,000 empty documents; seed 1169 `dropBeside(a,c2)` “Length exceeded!”) remain separate report-only observations.
