# Lean verification lane

Audited against `af72550c`. No Mathlib or other Lake dependencies. Lean is
pinned to `leanprover/lean4:v4.36.0`: on 2026-12-05,
`gh api repos/leanprover/lean4/releases/latest` returned tag `v4.36.0`,
`prerelease: false`, published 2026-11-16. The official release is
<https://github.com/leanprover/lean4/releases/tag/v4.36.0>.

Proof checking runs **only in CI** for this card. Run `lake build`,
`python3 scripts/audit.py`, and `lake exe enumerate` in that job. The audit
checks every declaration in `headlines.txt`, rejects missing output and any
axiom outside `propext`, `Quot.sound`, and `Classical.choice`, including
`sorryAx`. Its parser has positive and negative mutation probes.

## Library

`TransitionSystem` has a state type, initial predicate, and step relation.
`Reachable` is the reflexive initial/step closure. `Invariant` quantifies over
all reachable states. `inductiveInvariant` proves that initialization plus
preservation implies safety, with no bound on state type or path length.
`preservationRequired` is a mutation witness: initial value 0 followed by one
increment escapes the predicate `value = 0` if preservation is dropped.

`FiniteInstance` supplies a complete finite state universe and decidability.
`enumerate` computes bounded closure and reports distinct states, the number
of edges at closure, and `complete`. A fuel-exhausted result is explicitly
incomplete; its transition count is a placeholder zero, not a measured count.
The executable checks the Boolean toggle at fuel 3: complete, 2 states,
2 transitions. Fuel 0 must report incomplete. Enumeration correctness and
canonical JSON/FNV digest agreement with TypeScript are still open; this is
an agreement hook, not a completed §3.4 model-agreement check.

## C8: digit-list core

| Lean definition | TypeScript source at audited commit | Correspondence |
|---|---|---|
| `ValidDigits`, `NonzeroEnd` | `packages/sdk/src/orderKeys.ts:27–34` | Digits 0–61; positive last digit. Empty lower sentinel is separate. |
| `LexLT` | `orderKeys.ts:37–39` | Strict lexicographic digit-list ordering. ASCII/string encoding correspondence remains open. |
| `roundedMid` | `orderKeys.ts:55–56` | Nonnegative integer `Math.round((a+b)/2)` becomes `(a+b+1)/2`. |
| `above` | `orderKeys.ts:53–61` with `b = null` | Gap to digit 62, otherwise retain the lower head and recurse. |
| `between` | `orderKeys.ts:46–61` | Shared prefix consumed one digit at a time, lower padded with zero; gap, borrow upper head, or extend lower. |
| `keyBetween` | `orderKeys.ts:69–73` | Optional endpoints; this core expects validation by the caller. It does not port exceptions. |

Headline statements:

- `roundedMid_between`: any two natural digits separated by a gap greater
  than one have a rounded midpoint strictly between them.
- `roundedMid_nonzero`: that rounded midpoint is positive.
- `above_greater`: the open-upper result strictly exceeds any lower digit list,
  for arbitrary length.
- `above_nonzero`: the open-upper result never ends in zero.
- `above_valid`: valid base-62 input produces valid base-62 digits.
- `between_correct`: for arbitrary-length valid digit lists, an ordered pair
  with a canonical upper endpoint produces a valid, nonzero-ended key strictly
  between both endpoints. The empty lower sentinel is included.

The `between []` upper case totalizes an invalid input; it is not a claim about
TypeScript's behavior on invalid bounds. Examples exercise padded zero prefixes,
borrowing the upper head, extending the lower tail and upward rounding. Examples
are kernel-checked reductions, **not** exhaustive search or unbounded proofs.
The mutation witnesses replace a strict midpoint with its lower endpoint, and
replace a canonical output with `[0]`; the respective predicates reject them.
Additional probes reject a digit outside base 62 and equality in strict key order.

TypeScript string conformance and `keysBetween` ordering remain open in `OPEN.md`. No L4 is claimed: the design
requires L3 conformance and model agreement in addition to the proof link.
No production source is changed. M1 has a model-only counterexample; no concurrent production reproduction is claimed.

## W5: response ledger

| Lean definition/action | TypeScript source | Correspondence |
|---|---|---|
| `State : Nat → Cell` | `store.ts:1042–1053`, write contract §4.2 | A natural ID denotes the compound `(actor_scope, key)`; arbitrary keys and requests. |
| `claim` | `store.ts:1043–1059` | Unique-key claim; one volatile owner per key. Database locking is trusted. |
| `execute` | `store.ts:1079` | Callback effects remain transactional; executing does not yet increment durable effects. |
| `capture` | `store.ts:1080–1098` | Successful status and complete serialization before capture. Response is an opaque ID representing all stored bytes/headers. |
| `commit` | outer `db.begin`, `store.ts:1042–1101` | Empty ledger becomes stored response and durable effect count increments together. |
| `retry`, `reject` | `store.ts:1061–1076`, `store.ts:310–330` | Match fingerprint and replay stored response; mismatch returns no replay. |
| `abort`, `crash`, `reload` | transaction failure, `store.ts:1102–1110`; contract §4.3 | Clear volatile phase/reply, retain only committed data. |

`safe` ties the durable effect count to the presence of the stored row and
requires any replay to equal that row. `cell_preserved` proves each local action
preserves it; `ledger_invariant` lifts this to arbitrary keys and arbitrary
finite interleavings, including global crash/reload. `atMostOnce` and
`replayStored` are the two safety consequences. `reload_agrees` checks the
persisted-only reconstruction retains stored replies and durable effects.

This models a **retained** ledger entry: garbage collection/expiry is excluded.
The effect count is durable ghost history, not a proposed database column.
Serialization, response equality encoding, SQL isolation, fingerprint hashing,
publish/version behavior, liveness and the actual two-attempt retry limit are
not proved. Aborts deliberately overapproximate failure/cancellation. A replay
slot records the latest observed replay per key, not every HTTP request object.
The plain phase/action names are intended for the VER-1/VER-7 twin mapping;
state counts/digests are not yet compared. Mutation probes seed a second commit
and a recomputed (different) replay; each fails `safe` for its intended reason.

## M1: mirror guard

| Lean definition/action | TypeScript source | Correspondence |
|---|---|---|
| `beginImport` | `mirror.ts:849–868` | File metadata carries the version/timestamp it was based on. |
| `commitWrite` | `store.ts:2598–2605` | A distinct committed write increments the model's logical version; timestamps may coincide. |
| `apply false … finishImport` | `store.ts:2381–2390` | Divergent-content path accepts when current timestamp is not greater than the file base. |
| `apply true … finishImport` | hypothetical stronger guard | Atomic compare of strictly monotonic version and update; **not implemented by this PR**. |

`version_no_unbased_overwrite` proves every accepted import receipt names the
current version as its base. Each write/import advances the unbounded version;
the guard and update are one atomic model step. That atomicity is an explicit
assumption, not a proof of production's SELECT/UPDATE transaction isolation.

`timestamp_counterexample` is the mutation witness: import begins at version 0,
a concurrent writer commits version 1 with the same timestamp 0, then the import
finishes and overwrites version 1 using base 0. This is a three-action overlapping
operation trace, not a sequential import after a completed write. The executable
names it `KNOWN VIOLATION M1 equal timestamp model` and fails if its receipt
changes. The registry labels this as model-only. Real-code schedule reproduction,
missing/deleted pages, identical-content elision and conflict copies remain out
of scope. No real Postgres/PGlite conformance claim is made.

## A1–A5: authorization

| Lean definition | TypeScript source | Correspondence |
|---|---|---|
| `Principal`, `Entry`, `Context` | `authorize.ts:36–79` plus principal type | Same decision inputs; opaque IDs abstract string identity and normalized email equality. |
| `entryMatches`, `matchAcl` | `authorize.ts:114–137` | Subject JWS/PAT eligibility; subject takes precedence over email; highest matching grant. |
| `scopeRead` | `authorize.ts:140–159` | Public/authenticated/member/restricted visibility and guest floor. |
| `authorize`, `claimedDecision` | `authorize.ts:177–238` | Unclaimed short circuit, claimed read/write and exact reason precedence. |
| `activeRole` | caller contract in `authorize.ts:60–67` | Caller must discard invited/suspended roles; this is not performed inside TypeScript `authorize`. |

`write_implies_read` holds for every modeled input. `deny_by_default` states that
no local/owner/admin/ACL/scope grant yields neither permission on the claimed
branch. `claimed_guest_never_writes` requires a claimed owner, unauthenticated
principal, no role and no authoritative email. `dormant_grants_nothing` states
that replacing an inactive row by no role leaves the entire decision unchanged;
other grants may still allow access. Email theorems require the authoritative
flag and matching pinned issuer. `acl_locality` and `decision_locality` prove
that insertion/removal of a nonmatching entry at **any position** in an
arbitrary-length ACL leaves the result and complete decision unchanged.

Unverified/synced/anonymous origins collapse to `Via.other`. Empty ACL subject/email fields and principal email normalize to absence
(the source checks their truthiness); defined empty owner/issuer strings retain
an opaque ID distinct from absence. Email IDs stand for already-lowercased strings.
This is a control-flow abstraction, not a proof of JavaScript string truthiness,
Unicode lowercasing, principal resolution, middleware or route enforcement.
The recursive ACL fold has the same grant precedence as the loop; it does not
model execution cost or short-circuit iteration effects (the source is pure).

Mutation witnesses cover write-without-read, default grant, retaining dormant
admin, accepting an unrelated subject, and ignoring email authority/pinned issuer. Each probe compares the ordinary
decision with the seeded bad grant or bypass. A guest
with a forged admin context can write (`guestAdminMutation`): this refutes the
unqualified law for arbitrary inconsistent contexts, **not** the actual route
contract. The caller assumptions are explicit rather than silently weakening
that theorem.
