# Known violations

Defects found by verification and not yet fixed. See
[the design](README.md#35-known-violations) for the policy. Each row has a test
named `KNOWN VIOLATION <ID>` that asserts the counterexample still exists and
fails when it stops existing.

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|
| M1 | DB wins on import | `app.begin → app.commit(stamp ≤ file base) → external.edit → import.update`. Distinct committed data is replaced. Reachable on PGlite when a same-millisecond write commits between the flush read and file write; on PostgreSQL when an older-started transaction commits after the version read by the flush (now() stamps transaction start). | `mirror.test.ts` model; `mirror.conformance.test.ts`: 3 concurrent PGlite schedules each for equal and older stamps forced by direct row setup; durable reload. The PostgreSQL transaction-start scenario is unexecuted. | Replace timestamp identity with a monotonic revision incremented by every relevant write, and make compare/update atomic. Counter model assumes atomicity; does not prove PostgreSQL safety. |
| M3 | Committed write reaches mirror after reboot | `commit(equal stamp) → crash(before journal persist) → boot`: index timestamp equals row, so reconcile skips stale file. | Recovery model; real mirror at six crash boundaries with fresh store/mirror. First three equal-stamp cuts remain stale. | Reconcile content/revision rather than timestamps alone, or make durable enqueue part of commit. |
| M5 | HTML parser preserves island boundary | JSON text `<!--<script>` enters HTML script double-escaped state; closing island tag is consumed as text and trailing sentinel disappears. Regex round-trip still succeeds. | `packages/web/verification/bookfile.conformance.test.ts`, Chromium; happy-dom fails to model this tokenizer state. | Escape `<` in island JSON; retain browser-level regression. |
| M6 | Import survives live collaboration checkpoint | Seed live document → dirty it → import external snapshot → checkpoint old live document; persisted page loses external snapshot. | `mirrorCollab.conformance.test.ts`: concurrent import/checkpoint schedules, fresh durable reload. | Route import through snapshot fence/reseed policy; decide how external snapshots merge with live CRDT edits. |
