# Better collaboration on database setup

The approved design follows the database portion of the [write contract](../write-contract.md). Unversioned writes remain available during upgrades. Requiring a revision for every schema replacement remains a separate owner decision.

## Why a server check is needed

Two devices can both read revision 17, then submit different schemas. A local queue cannot see the other device's pending request. Without a revision check, both writes succeed and one setup disappears. Guarded writes use the existing SDK types `StoredDatabase.rev`, `DatabaseUpdate.expectedRev` and `DatabaseConflict`.

## Read and write

1. Give existing and new databases a positive integer revision starting at 1. Return it on every database read and successful update. The token covers the name and schema. Row edits use their own page revisions. After a purge, retain just the database ID and last revision until the ID returns. Restore above both that revision and the bundle revision, starting at 2 if neither is available.
2. After checking access and managed-database rules, validate a supplied `expectedRev` as a positive safe integer. Reject invalid values with HTTP 400. Compare the token and increment the revision atomically in the same transaction as the change, including any form-publication cleanup. An unchanged write succeeds with the current revision even when the token is stale. Apply the same guard to local and remote writes.
3. If another writer committed first, return HTTP 409 with the existing `rev-conflict` envelope, database ID, expected and current revisions, and the current database. Return 404 instead if the caller cannot read the host page. Leave the schema, publication state and row stream untouched. Preserve existing missing-target and access errors.

## Resolving a conflict

Send `expectedRev` only when the database read used to prepare the edit returned a valid `rev`. On 409, compare that snapshot with the returned database. Replay an independent edit by stable ID at most once with the new revision and a fresh idempotency key. For example, a column addition can preserve a group rename. Never attach a fresh revision to an old replacement schema. Stop if the same field changed, a required target disappeared, or the second attempt conflicts. Restore the confirmed panel and show the existing failed-save status. A transport replay of an identical request keeps its original key.

## Compatibility and rollout

- **Older clients** can omit the token under the current contract. Their writes still increment the revision, so newer writers detect them. An old client can still overwrite newer work. Full protection requires owner approval to reject unversioned schema replacements in a future contract.
- **Mixed versions.** Servers before this change can advertise `writeContract: 1` but return no database revision. That flag alone cannot establish support. Without a database `rev`, omit the guard and keep the app queue and fresh reads. On a legacy server a timed-out write can arrive after a newer edit and overwrite it while the panel still says “Saved”. Only a server-side revision check can prevent that late write from replacing the newer edit.
- **MCP and AI** pass the revision from the read that informed the tool call through SDK helpers to the store. MCP also records the revision when queuing property suggestions. On acceptance, use the reviewed property's ID and its recorded before and after values to replay only the approved change over a fresh read. This works for older suggestions too. If the target disappeared, the new ID is already in use or the same field changed, leave the suggestion open. Apply the same check to server-managed schema updates.

To verify collaboration, race two writers against one revision in both stores. Verify one success, one conflict, unchanged publication on rejection, bounded replay, and legacy compatibility.
