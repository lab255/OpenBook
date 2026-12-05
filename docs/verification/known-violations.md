# Known violations

Defects found by verification and not yet fixed. See
[the design](README.md#35-known-violations) for the policy. Each row has a test
named `KNOWN VIOLATION <ID>` that asserts the counterexample still exists and
fails when it stops existing. W8 entries below are model counterexamples with
concurrent Postgres tests supplied; those database tests were **not executed
locally** (no configured Postgres). CI runs them in `postgres-concurrency`.

| ID | Invariant | Shortest counterexample | Reproduction / affected code | Decision needed |
|----|-----------|-------------------------|------------------------------|-----------------|
| W2-PUBLISH | No-op save publishes nothing | Seed a page; PUT the identical stored snapshot; a `page` event is published although `updated_at` and versions are unchanged. | `writeHttp.conformance.test.ts`; `app.ts` PUT `/api/pages/:id` publishes unconditionally for a non-replay. | Carry a no-op signal to the publish layer, or narrow the contract to storage. |
| W4-COLLISION | Restore returns precisely the trash batch; structural trash/restore identity | Two-page chain: trash child → trash parent with the same timestamp → restore parent also restores the separately trashed child. | `write-tree.test.ts`, `writeTree.conformance.test.ts`; `store.ts` `deletePage` / `restorePage`. PGlite reproduction uses two calls in one real transaction, where `now()` is shared. | Use a batch identity independent of timestamps, or explicitly accept collisions. |
| W4-GAP | Restore returns precisely the trash batch; structural trash/restore identity | Three-page chain: trash middle → restore leaf → trash root → restore root leaves the leaf trashed, despite root and leaf belonging to the second batch. | `write-tree.test.ts`, `writeTree.conformance.test.ts`; `restorePage` recursive traversal stops at the older trashed middle page. | Decide whether nested restores are allowed; traverse through older trash when selecting a batch if they are. |
| W6 | Stale `expectedRev` is rejected | Two clients GET the same page → both PUT different names with `expectedRev: 0` concurrently → both return 200. GET `/api/instance` advertises `writeContract: 1`; page responses have no `rev`. | `writeHttp.conformance.test.ts`; `app.ts` instance and page PUT routes, `store.ts` `upsertPageTx`. | Implement revision guards or stop advertising the full revision contract. |
| W8-STAMP | Concurrent same-content saves preserve unchanged-block authorship | A reads old content → B reads old content → A writes new content as A → B writes identical content as B. The two results disagree about the unchanged block's author. | `write-rmw.test.ts` (14 states/14 edges); `writePath.pg.ts` (unexecuted locally); `upsertPageTx` prior-data read. | Serialize prior read through write or explicitly revise authorship/no-op semantics. |
| W8-CHECKPOINT | Checkpoint preserves metadata | Checkpoint reads name → renamer reads → rename commits → checkpoint writes the captured old name. | `write-rmw.test.ts` (12 states/13 edges); `writePath.pg.ts` (unexecuted locally); `saveServerDoc` name/data read then `upsertPageTx`. | Protect metadata between read and checkpoint or update only checkpoint-owned fields. |
| W8-COALESCE | Concurrent captures coalesce without duplicate versions | A's capture snapshot sees no recent version → B's snapshot sees no recent version → both capture the same prior snapshot and commit. | `write-rmw.test.ts` (13 states/14 edges); `writePath.pg.ts` (unexecuted locally); `upsertPageTx` `INSERT ... SELECT ... NOT EXISTS`. | Serialize the coalescing decision and capture for a page. |

The unlocked `restorePage` guard is **not** recorded as a concurrency defect:
its UPDATE reads the current root timestamp in the same statement snapshot used
to select descendants. The bounded restore model checks this behavior; a mutant
that uses the earlier guard timestamp fails. The sequential collision and
traversal-gap defects above remain independently confirmed.
