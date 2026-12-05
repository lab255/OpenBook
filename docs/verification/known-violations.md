# Known violations

Defects found by verification and not yet fixed. See
[the design](README.md#35-known-violations) for the policy. Each row has a test
named `KNOWN VIOLATION <ID>` that asserts the counterexample still exists and
fails when it stops existing. Traces labelled “model shortest” are breadth-first
minimal at the stated model bounds; implementation witnesses are not claimed
minimal over all application executions.

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|
| C6 | No persister/idempotency deadlock | Model shortest, 3 steps: checkpoint begins → outer transaction acquires mutex → fence freezes and waits. Real: checkpoint pauses before owning-store query → outer idempotent callback holds PGlite mutex → checkpoint requests mutex → fence awaits checkpoint. | `collab-deadlock.test.ts`; `server/src/collabDeadlock.conformance.test.ts` (real PGlite, 6 schedules / 4 deadlocks). Also reproduces `loadBase` (6 / 4), and a dirty other-page TTL sweep during merge finalization (3 / 3). Affects `app.ts` snapshot boundary, `store.ts:idempotentWrite`, `collabPersist.ts:quiesce/ensure`, `dbCore.ts:PgliteDb`. | Choose transaction/fence ordering and transaction-aware loading/checkpoint ownership. Do not await owning-store work while holding its process mutex. |
| C5 | Confirmed client edits remain durable or saveable | Model shortest, 7 steps: join → edit → debounce/capture → stale REST capture → save commit → confirmation → stale REST commit. Both clients can subsequently leave without repairing the lost op. | `collab-election.test.ts` (2–3 clients); `ui/src/blockeditor/__tests__/saver.conformance.test.ts` (two real Y.Docs, separate awareness views, 10 schedules: 7 lose, 3 retain; fresh reload). Affects `saver.ts` confirmation and `server` origin handling under whole-snapshot replacement. | Choose durable merge/version checking or a reconciliation rule that revokes stale confirmations. The stored-page delta path reduces exposure; its whole-snapshot fallback and ordinary PUT still need a policy. |
| C3-close | Shutdown retains acknowledged edits after storage failure | Model shortest, 5 steps: ingest → close begins → checkpoint capture → checkpoint fails → close drops document. | `collab-persister.test.ts`; `server/src/collabPersist.conformance.test.ts`, `KNOWN VIOLATION C3 close…`; reload is empty after the reported failure. Affects `collabPersist.ts:close`. | Reject/retain/recover on failed shutdown rather than destroying dirty documents after logging. |
| C3-evict | Eviction preserves the canonical union across stale snapshot writes | Witness: ingest → successful checkpoint → stale fenced PUT → concurrent other-page ingest exceeds capacity → frozen but clean canonical entry is evicted → merge sees no canonical entry → reload lacks the op. Eviction *before* the stale PUT also exposes the cold-page direct-write path. | `server/src/collabPersist.conformance.test.ts`, `KNOWN VIOLATION C3 eviction…` (capacity 1, 3 schedules: 2 lose, 1 retains). Affects `collabPersist.ts:evictLruIfNeeded/isClean/mergeSnapshot`. | Protect frozen entries from eviction and decide how cold-page stale PUTs preserve previously acknowledged operations. |
| C3-rollback | A rolled-back overwrite does not discard pending acknowledged edits | Witness: ingest dirty op → idempotent transaction → overwrite fence completes/reseeds → outer callback throws → DB rolls back but canonical entry stays dropped → reload lacks op. | `server/src/collabDeadlock.conformance.test.ts`, `KNOWN VIOLATION C3 restore fence…` (real PGlite + fresh Y.Doc). Affects `collabPersist.ts` overwrite finalization composed with `store.ts:idempotentWrite`. | Coordinate in-memory finalization with outer commit/rollback; pending edits are not in the durable version captured by a restore. |

C3/C5/C6 are **violated**, not promoted to an assurance level by a green
counterexample test. C4's finite model checks pass, with mutation probes and
bounded implementation schedules; this is not an unbounded proof or a claim
about PostgreSQL MVCC.
