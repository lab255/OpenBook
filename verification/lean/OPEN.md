# Open proof obligations (outside the build)

These are not proved and must not be counted as completed catalogue invariants.

1. **C8 finite upper endpoint.** For valid base-62 digit lists `a`, `b`,
   `a` either empty or with positive last digit, `b` nonempty with positive last
   digit, and strict lexicographic `a < b`, prove
   `a < between a b < b`, valid output digits, and a positive final digit.
   The port exists; only open-upper and separated-head arithmetic are proved.
2. **C8 encoding/conformance.** Establish ASCII base-62 string ordering equals
   `LexLT`, validation exceptions match, and `keyBetween` digit-list results
   match the TypeScript implementation. Prove `keysBetween` ascending for all
   nonnegative counts and clarify JavaScript bitwise-count limits.
3. **Enumerator correctness/agreement.** Prove soundness and fixed-point
   completeness of `enumerate`; implement canonical state serialization and
   the TypeScript 64-bit XOR/FNV digest, then compare protocol twins at common
   bounds. Current executable only checks a two-state library fixture.
4. **W5 response ledger.** Model claim/execute/capture/commit/abort/retry/crash
   for arbitrary requests and keys from `store.ts:1034–1111` and
   `docs/write-contract.md` §4. Prove committed at-most-once effects and exact
   response replay, with rollback and a persisted-only reload leg. Retention
   expiry must be an explicit scope boundary.
5. **M1 mirror guard.** Model strictly monotonic version guards and prove stale
   imports rejected. Separately construct the timestamp-equality reachable
   counterexample, bind it to real concurrent code and register any confirmed
   defect. No real-code defect is established by this card yet.
6. **A1–A5 authorization.** Port the entire ladder and arbitrary-length ACL
   traversal. Caller-supplied context well-formedness must be explicit for guest
   and dormant-role laws: `authorize` accepts a role and email-authority flag
   computed elsewhere. Do not silently assume these laws for inconsistent
   contexts. Prove write implies read, default denial, claimed guest safety,
   dormant/no-authority grants, and ACL locality under precise matching rules.
