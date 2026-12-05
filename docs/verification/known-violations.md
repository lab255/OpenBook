# Known violations

Defects found by verification and not yet fixed. See
[the design](README.md#35-known-violations) for the policy. Each row has a test
named `KNOWN VIOLATION <ID>` that asserts the counterexample still exists and
fails when it stops existing.

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|
| A7-DB-ORACLE | A7 existence hiding | Claimed instance, restricted host with database; guest GET existing database → 404 `page not found`, guest GET missing database → 404 `database not found`. | `accessEnumeration.conformance.test.ts`, `KNOWN VIOLATION A7-DB-ORACLE`; `access.ts:requireDbAccess` | All 43 differing pairs (34 database, 9 comment/suggestion) are pinned in `access-oracle-pairs.json`. Decide uniform denial envelopes; then turn reproduction into a guard. |
| A7-DIRECT | Secondary page agent-edits gate | Owner-bound write PAT; page mode `suggest`; PUT → 403, DELETE → 204; POST restore → 200; comment DELETE → 204; suggestion PATCH → 200 and DELETE → 204, including token-created review items. | `accessTrash.conformance.test.ts`, `KNOWN VIOLATION A7-DIRECT`; `app.ts` DELETE page / POST restore handlers | Decide whether trash/restore and review-item removal/resolution require direct-edit policy and enforce consistently. |
| A7-MANAGED | Secondary managed-page gate | Managed-page predicate true; owner PUT → 403, POST valid empty Yjs update to `/updates` → 204. | `accessTrash.conformance.test.ts`, `KNOWN VIOLATION A7-MANAGED`; `app.ts` `/updates` | Decide relay policy for managed usage pages; admission only; non-durable unless the server persister is on. Usage figures live in row properties and are unaffected. The relay route’s “Persists NOTHING” comment is stale when the persister is enabled; durable block-document replacement is not claimed here. |
| A10 | Immediate PAT stream revocation | Open page SSE or `/api/live` using valid PAT → revoke PAT → publish page → existing stream gate admits content. Two sequential endpoint orders per channel; no internal race-schedule claim. | `accessRevocation.conformance.test.ts`, `KNOWN VIOLATION A10`; `access.ts:streamGates`, `store.ts:revokeAgentToken` | Decide stream credential revalidation/termination semantics, then add it without stale allow. |
