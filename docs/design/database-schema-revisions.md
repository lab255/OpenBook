# Proposal for guarding database edits across devices

**Owner decision requested.** Adopt the database portion of the [write contract](../write-contract.md) in the server, desktop store and first-party writers. Keep unversioned writes available during upgrades. Decide separately whether to require a revision for every schema replacement after older clients have had time to upgrade.

**Estimate** — Medium, about 3–5 days for the store, API, app and focused concurrency tests. MCP and AI are the open-ended part, especially deferred approvals.

## Why a server check is needed

Two devices can both read revision 17, then submit different schemas. A local queue cannot see the other device's pending request. Today the store replaces the entire schema and both writes succeed. The SDK already defines optional `StoredDatabase.rev`, `DatabaseUpdate.expectedRev` and `DatabaseConflict`. The database store still needs to enforce them.

## Read and write

1. Give existing and new databases a positive integer revision starting at 1. Return it on every database read and successful update. The token covers the name and schema. Row edits use their own page revisions.
2. After checking access and managed-database rules, validate a supplied `expectedRev` as a positive safe integer. Reject invalid values with HTTP 400. Compare the token and increment the revision atomically in the same transaction as the change, including any form-publication cleanup. An unchanged write with a matching token keeps its revision. Apply the same guard to local and remote writes.
3. If another writer committed first, return HTTP 409 with the existing `rev-conflict` envelope, database ID, expected and current revisions, and the current database if the caller can read it. Leave the schema, publication state and row stream untouched. Preserve existing missing-target and access errors.

## Resolving a conflict

Send `expectedRev` only when the database read used to prepare the edit returned a valid `rev`. On 409, compare that snapshot with the returned database. Replay an independent edit by stable ID at most once with the new revision and a fresh idempotency key. For example, a column addition can preserve a group rename. Never attach a fresh revision to an old replacement schema. Stop if the same field changed, a required target disappeared, or the second attempt conflicts. Restore the confirmed panel and show the existing failed-save status. A transport replay of an identical request keeps its original key.

## Compatibility and rollout

- **Older clients** can omit the token under the current contract. Their writes still increment the revision, so newer writers detect them. An old client can still overwrite newer work. Full protection requires owner approval to reject unversioned schema replacements in a future contract.
- **Mixed versions.** The current server already advertises `writeContract: 1` but returns no database revision. That flag alone cannot establish support. Without a database `rev`, omit the guard and keep the app queue and fresh reads. A timed-out write can arrive after a newer edit and overwrite it while the panel still says “Saved”. Only a server-side revision check can prevent that late write from replacing the newer edit.
- **MCP and AI** should pass the revision from the read that informed the tool call through SDK helpers to the store. Today the AI bridge receives an approved replacement schema without the original snapshot or a field-level edit. The app cannot distinguish an intentional removal from a group added after approval. It must preserve the approved patch until proposals carry the base revision and edit intent. Return a conflict for review when intent is ambiguous or the base is missing. Require fresh approval for a changed proposal. Apply the same check to server-managed schema updates.

Before rollout, race two writers against one revision in both stores. Verify one success, one conflict, unchanged publication on rejection, bounded replay, and legacy compatibility.
