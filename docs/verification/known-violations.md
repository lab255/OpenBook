# Known violations

Defects found by verification and not yet fixed. See
[the design](README.md#35-known-violations) for the policy. Each row has a test
named `KNOWN VIOLATION <ID>` that asserts the counterexample still exists and
fails when it stops existing.

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|
| A7-DB-ORACLE | A7 existence hiding | Claimed instance, restricted host with database; guest GET existing database → 404 `page not found`, guest GET missing database → 404 `database not found`. | `accessEnumeration.conformance.test.ts`, `KNOWN VIOLATION A7-DB-ORACLE`; `access.ts:requireDbAccess` | Decide uniform database denial envelope; then turn reproduction into a guard. |
| A7-DIRECT | Secondary page agent-edits gate | Owner-bound write PAT; page mode `suggest`; PUT → 403, DELETE → 204; POST restore → 200. | `accessTrash.conformance.test.ts`, `KNOWN VIOLATION A7-DIRECT`; `app.ts` DELETE page / POST restore handlers | Decide whether trash/restore require direct-edit policy and enforce consistently. |
| A7-MANAGED | Secondary managed-page gate | Managed-page predicate true; owner PUT → 403, POST valid empty Yjs update to `/updates` → 204. | `accessTrash.conformance.test.ts`, `KNOWN VIOLATION A7-MANAGED`; `app.ts` `/updates` | Decide relay policy for managed usage pages; reproduction establishes relay admission, not a durable overwrite. |
| A10 | Immediate PAT stream revocation | Open page SSE using valid PAT → revoke PAT → publish page → existing stream gate admits content. All six revoke/publish schedules complete. | `accessRevocation.conformance.test.ts`, `KNOWN VIOLATION A10`; `access.ts:streamGates`, `store.ts:revokeAgentToken` | Decide stream credential revalidation/termination semantics, then add it without stale allow. |
| A11 | Trashed-page sub-route reachability | Save page/version → trash → owner GET main page = 404, GET versions/comments/edits/ACL/visibility/agent-edits/suggestions/awareness = 200; stored version GET = 200, relay POST `/updates` = 204. | `accessTrash.conformance.test.ts`, `KNOWN VIOLATION A11`; `store.ts:decidePageAccess`, `app.ts` sub-route gates | Define permitted trash metadata/recovery routes versus forbidden content/relay access; preserve intended restore/purge paths. |
