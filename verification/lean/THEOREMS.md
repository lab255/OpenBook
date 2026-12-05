# Audited theorem catalogue

Every theorem is listed, including helpers and named examples; inclusion in this audit is not an assurance-level claim.

| Theorem | Plain statement |
|---|---|
| `OpenBook.Authorize.acl_locality` | Inserting a nonmatching entry anywhere in an ACL leaves its selected grant unchanged. |
| `OpenBook.Authorize.claimed_guest_never_writes` | A claimed-instance unauthenticated principal with no role and no authoritative email cannot write. |
| `OpenBook.Authorize.claimed_write_read` | The claimed-branch permission calculation never grants write without read. |
| `OpenBook.Authorize.decision_locality` | Inserting a nonmatching entry anywhere leaves the complete authorization decision unchanged. |
| `OpenBook.Authorize.defaultGrantNontrivialityWitness` | Forcing a default write grant changes a denied decision into an allowed one. |
| `OpenBook.Authorize.deny_by_default` | Claimed authorize denies both permissions when local, owner, admin, ACL and visibility grants are absent. |
| `OpenBook.Authorize.emailAuthorityNontrivialityWitness` | Forging the authoritative-email flag changes the chosen example from nonmatching to matching. |
| `OpenBook.Authorize.emailIssuerNontrivialityWitness` | Changing the pinned issuer to the entry issuer makes the chosen wrong-issuer example match. |
| `OpenBook.Authorize.email_requires_authority` | An email-only entry cannot match when the authoritative-email flag is false. |
| `OpenBook.Authorize.email_requires_pinned_issuer` | An email-only entry cannot match when its issuer differs from the configured authority. |
| `OpenBook.Authorize.guestAdminNontrivialityWitness` | Forging an admin role for a guest makes the chosen denied write become allowed. |
| `OpenBook.Authorize.guest_acl_none` | An unauthenticated principal without authoritative email receives no ACL grant, for any list length. |
| `OpenBook.Authorize.guest_matches_none` | An unauthenticated principal without authoritative email cannot match any single ACL entry. |
| `OpenBook.Authorize.localityNontrivialityWitness` | Ignoring subject matching lets an unrelated-subject entry change the chosen decision. |
| `OpenBook.Authorize.missingAuthorityNontrivialityWitness` | Forging an authoritative email context with absent issuer and absent authority can grant a write through authorize. |
| `OpenBook.Authorize.missing_issuer_decision_locality` | An issuer-less email-only entry cannot change authorize when a true authoritative flag requires a present authority. |
| `OpenBook.Authorize.other_subject_locality` | An entry naming another subject cannot change this principal’s authorization decision at any ACL position. |
| `OpenBook.Authorize.unauthorized_email_decision_locality` | An email-only entry cannot change authorize when the authoritative-email flag is false. |
| `OpenBook.Authorize.unclaimed_default_deny` | An unclaimed instance with guests off denies a caller that is neither local nor authenticated. |
| `OpenBook.Authorize.writeReadNontrivialityWitness` | A seeded decision that grants write but denies read violates the write-implies-read predicate. |
| `OpenBook.Authorize.write_implies_read` | Every modeled authorize result granting write also grants read. |
| `OpenBook.Authorize.wrong_issuer_decision_locality` | A wrong-issuer email-only entry cannot change authorize at any ACL position. |
| `OpenBook.Idempotency.active_has_no_stored_row` | Every reachable executing or captured request owns the unique claim and has no committed response row. |
| `OpenBook.Idempotency.all_keys_at_most_once_between_purges` | Every reachable key has at most one durable effect in its current purge epoch, with arbitrarily many keys and requests. |
| `OpenBook.Idempotency.all_keys_invariant` | The per-request exclusion, per-epoch count and replay invariants hold for every key under key-local actions and global crashes. |
| `OpenBook.Idempotency.atMostOnceBetweenPurges` | A reachable single-key state has at most one durable effect since that key’s most recent purge. |
| `OpenBook.Idempotency.different_fingerprint_never_replays` | A reachable request cannot return a replay whose observed row has a different fingerprint. |
| `OpenBook.Idempotency.exclusive` | The inductive invariant forces any two active request IDs for one key to be equal. |
| `OpenBook.Idempotency.failed_attempt_consumes_no_key` | Aborting a reachable active attempt leaves no stored row and zero durable effects in the current epoch. |
| `OpenBook.Idempotency.ledger_invariant` | Every reachable single-key state satisfies the count, claim-exclusion and replay invariants. |
| `OpenBook.Idempotency.mutual_exclusion` | At most one request for a key can be executing or captured in any reachable state. |
| `OpenBook.Idempotency.purge_cannot_run_during_claim` | A reachable active claim has no completed row, so the purge transition cannot be enabled for that key. |
| `OpenBook.Idempotency.reload_agrees` | Persisted-only reconstruction retains the committed row, durable effect count and purge epoch by definition. |
| `OpenBook.Idempotency.replace_preserved` | Replacing one request preserves the invariant when its new phase, other active requests, count and reply obligations hold. |
| `OpenBook.Idempotency.replay_mutant_reachable` | The corrupted-replay transition reaches a response differing from the observed stored response after six actions. |
| `OpenBook.Idempotency.replay_response_and_fingerprint` | Every reachable replay returns its observed row’s response and matches the request fingerprint. |
| `OpenBook.Idempotency.retire_preserved` | Retiring the sole active request preserves the invariant when its terminal phase cannot replay and the new count agrees with storage. |
| `OpenBook.Idempotency.same_fingerprint_replays_without_effect` | A waiting matching request with a released claim can replay the stored response without changing durable effects or the stored row. |
| `OpenBook.Idempotency.step_preserved` | Every ordinary request, purge or crash transition preserves the single-key invariant. |
| `OpenBook.Idempotency.stored_row_blocks_execution` | While a completed row remains stored, no request for that key can be executing or captured. |
| `OpenBook.Idempotency.unique_rule_mutant_reachable` | Bypassing unique-key ownership lets two requests commit two effects without a purge in an eight-action reachable trace. |
| `OpenBook.MirrorGuard.timestamp_counterexample` | An import spanning a distinct write with an equal timestamp reaches an unbased-overwrite receipt in the atomic-import model. |
| `OpenBook.MirrorGuard.version_no_unbased_overwrite` | The hypothetical atomic version guard records only matching base/current receipts by its definition, earning no M1 credit. |
| `OpenBook.MirrorGuard.version_preserved` | Each hypothetical atomic version-guard action preserves matching import receipts. |
| `OpenBook.OrderKeys.above_greater` | The open-upper midpoint is lexicographically greater than any lower digit list. |
| `OpenBook.OrderKeys.above_nonzero` | The open-upper midpoint always ends in a positive digit. |
| `OpenBook.OrderKeys.above_valid` | The open-upper midpoint preserves valid base-62 digits. |
| `OpenBook.OrderKeys.between_correct` | Valid ordered digit lists with a canonical upper endpoint produce a valid nonzero-ended midpoint strictly between them. |
| `OpenBook.OrderKeys.borrowUpperExample` | The named example verifies borrowing the upper head when its tail keeps the result below the upper bound. |
| `OpenBook.OrderKeys.digits_cons` | Prepending a valid digit to valid digits preserves digit validity. |
| `OpenBook.OrderKeys.digits_single` | A singleton containing a valid digit has valid digits. |
| `OpenBook.OrderKeys.digits_tail` | Removing the head of a valid digit list preserves digit validity. |
| `OpenBook.OrderKeys.end_cons` | Prepending any digit preserves a positive final digit. |
| `OpenBook.OrderKeys.end_nonempty` | A list with a positive final digit cannot be empty. |
| `OpenBook.OrderKeys.end_tail` | Removing the head of a list with a positive final digit preserves that property when the tail is nonempty. |
| `OpenBook.OrderKeys.endpointNontrivialityWitness` | Returning the lower endpoint fails the strict midpoint predicate. |
| `OpenBook.OrderKeys.extendLowerExample` | The named example verifies extending the lower tail across adjacent leading digits. |
| `OpenBook.OrderKeys.identicalKeyNontrivialityWitness` | A key is not strictly lexicographically less than itself in the chosen example. |
| `OpenBook.OrderKeys.invalidDigitNontrivialityWitness` | The singleton digit 62 fails base-62 digit validity. |
| `OpenBook.OrderKeys.keyBetween_correct` | Optional-bound keyBetween produces valid nonzero-ended digits above the lower bound and below any finite upper bound. |
| `OpenBook.OrderKeys.lex_nonempty` | The upper list of a strict lexicographic comparison is nonempty. |
| `OpenBook.OrderKeys.openEndpointsExample` | The named example verifies that two open endpoints produce the middle digit 31. |
| `OpenBook.OrderKeys.roundUpExample` | The named example verifies upward rounding of an odd digit sum. |
| `OpenBook.OrderKeys.roundedMid_between` | Rounded integer midpoint lies strictly between natural digits separated by more than one. |
| `OpenBook.OrderKeys.roundedMid_nonzero` | A rounded midpoint across a gap greater than one is positive. |
| `OpenBook.OrderKeys.zeroNontrivialityWitness` | A singleton zero fails the positive-final-digit predicate. |
| `OpenBook.OrderKeys.zeroPrefixExample` | The named example verifies padding the empty lower bound through a shared zero prefix. |
| `OpenBook.inductiveInvariant` | Initialization and step preservation imply the invariant for every reachable state. |
| `OpenBook.preservationNontrivialityWitness` | A one-step counter violates the initial-only predicate when preservation is omitted. |
