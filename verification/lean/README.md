# Lean verification lane

Audited against `af72550c`. This lane proves properties of explicit abstractions;
**no row earns L4**, and no production line is changed. Review corrections remove
the previous single-phase W5 argument and the Lean-only dormant-role claim.
[THEOREMS.md](THEOREMS.md) gives one plain sentence for every audited theorem,
including helpers, named examples and non-triviality witnesses.

Lean is pinned to `leanprover/lean4:v4.36.0`, with Std only and no Mathlib.
On 2026-12-05 `gh api repos/leanprover/lean4/releases/latest` returned `v4.36.0`,
`prerelease=false`, published 2026-11-16:
<https://github.com/leanprover/lean4/releases/tag/v4.36.0>.
All Lean execution for this card is **CI only**; no local toolchain is installed.

## Checked scope

| Row | What is proved | Assumptions | What is not proved |
|---|---|---|---|
| Library | Inductive initialization/preservation implies reachability safety. | The supplied transition relation. | Correctness of the finite enumerator and protocol digest agreement. |
| C8 | `keyBetween_correct`: strict lower bound, strict finite upper bound, valid digits and nonzero last digit, for arbitrary-length digit lists. | Valid base-62 lower digits, canonical ordered finite upper endpoint; `none` is an open bound. | String encoding, input exceptions, TypeScript conformance and `keysBetween`. |
| W5 | Per-request claim exclusion, no stored row during execution/capture, at most one durable effect per key **between purges**, response/fingerprint replay agreement, rejection of different fingerprints, rollback releases the key, and no purge during a live claim. | Unique-key acquisition and atomic transaction commit/rollback; one callback's durable effect is counted as one operation. | SQL isolation/locking implementation, callback/publish/version conformance, fairness, exact retry limit, retention-clock selection and cross-language agreement. |
| M1 | A reachable equal-timestamp counterexample in an atomic-import abstraction. | Divergent content and equal timestamps for distinct writes. | Production SELECT/UPDATE gap, real concurrency reproduction, or safe production imports. The version-guard result is definitional for a hypothetical atomic guard and earns **no M1 credit**. |
| A1 | `authorize` write implies read on every modeled input. | Identifier/enum abstraction. | Caller resolution, string semantics and route conformance. |
| A2 | Claimed `authorize` denies when local/owner/admin/ACL/scope grants are absent; unclaimed `authorize` denies when guests are off and caller is neither local nor authenticated. | Explicit hypotheses in the two theorems, including claimed/unclaimed status. | Arbitrary routes or policy construction. |
| A3 | Claimed unauthenticated callers never write. | `owner=some owner`, `via=other`, `role=none`, `emailAuthoritative=false`; the last two are caller-contract obligations. | Safety of callers that forge admin or authoritative-email context. |
| A4 dormant | **Unproved; removed from headlines.** | Owned by `resolveMemberRole` conformance. | Roster status resolution; the old Lean-only `activeRole` helper was not evidence. |
| A4 email | An unauthorized, wrong-issuer, or missing-issuer email entry can be inserted/removed without changing the entire `authorize` decision. | Subject absent; missing-issuer law additionally requires `emailAuthoritative=true → emailAuthority.isSome=true`. | Proof that callers enforce that implication or implement JavaScript lowercase/authority rules. |
| A5 | A different-subject entry, or any nonmatching entry, can be inserted/removed anywhere without changing the entire decision. | Subject differs from the principal, or explicit nonmatch; arbitrary ACL length. | String-to-ID conformance. |

## Library and audit

`TransitionSystem`, `Reachable`, and `Invariant` supply the induction library.
`FiniteInstance` requires an explicit complete universe and decidability.
`enumerate` reports distinct state count and fixed-point completion, with a fuel
bound on expansion rounds. Its Boolean fixture has fuel 3, 2 states, 2 edges,
`complete=true`; fuel 0 must report incomplete. The transition count is zero as
a placeholder on incomplete runs. This is not protocol model agreement.

CI runs `python3 scripts/build.py` (which executes `lake build`),
`python3 scripts/audit.py`, and `lake exe enumerate`. The build wrapper rejects
any `declaration uses … sorry` warning even if Lean exits zero. The audit compares
all named `theorem` declarations in `OpenBook/*.lean` against `headlines.txt`,
then checks transitive axioms for every name. Only `propext`, `Quot.sound`, and
`Classical.choice` are allowed. Helpers are public and audited; former anonymous
examples are named and audited. Unsupported declaration syntax fails closed.
Inventory omissions, missing axiom output, forbidden axioms and admitted-build
warnings have rejection probes. Mirrored TypeScript paths trigger this workflow;
rerunning the proofs is a review signal, **not** an automatic conformance proof.

## C8 source map

| Lean | TypeScript (`packages/sdk/src/orderKeys.ts`) |
|---|---|
| `ValidDigits`, `NonzeroEnd` | 27–34: base-62/nonempty/nonzero-ended validation. |
| `LexLT` | 37–39: lexicographic comparison, without the string encoding proof. |
| `roundedMid` | 55–56: `Math.round((a+b)/2)` on nonnegative integer digits. |
| `above` | 53–61 with `b=null`: choose a gap digit or extend the lower head. |
| `between` | 46–61: consume common/padded-zero prefix; gap/borrow/extend branches. |
| `keyBetween` | 69–73: optional bounds; validation exceptions are outside the core. |

An empty finite upper list is an invalid-input totalization, not a statement
about TypeScript behavior. `BelowUpper … none` represents the open sentinel,
not a separately proved numerical fraction interpretation. Endpoint, zero digit,
out-of-range digit and equal-key checks are **non-triviality witnesses**, not
reachable protocol mutants.

## W5 source map and concurrency semantics

| Lean | Production (`packages/server/src/store.ts`; write contract §4) |
|---|---|
| `State.phase : Nat → Phase` | Arbitrarily many request attempts for one compound `(actor_scope,key)`; each retry may be a fresh request ID with the same fingerprint. |
| `beginRequest`, `claim` | 1043–1059: INSERT waits on the unique key; only one request acquires it while row absent. |
| `executing`, `capture` | 1079–1098: callback work is transactional; successful response serialization precedes capture. |
| `commit` | Outer `db.begin`, 1042–1101: callback effect and captured row become durable together. **No empty-row or ownership guard is put on commit.** |
| `replay`, `reject` | 1061–1076 and 310–330: after the holder releases, read the committed row and compare fingerprint. |
| `abort`, `crash`, `reload` | 1102–1110 and §4.3: rollback volatile effects/claim; reload retains only committed row, epoch and durable ghost count. |
| `purge` | 3741–3760: only completed response rows can expire; in-flight claims have no completion time. Any completed row may be purged in the abstraction. |
| `Ledger`, `LedgerStep` | Arbitrarily many independent compound keys; requests are indexed within each key. |

A waiting request has no execution transition while the holder exists. On abort
it can acquire the newly free key; on commit it can replay or reject the stored
fingerprint. `Inv.exclusion` proves that active per-request phases have the same
owner and no committed row; it is preserved, not a guard on commit. The durable
counter increments at atomic commit because callback writes roll back on abort.
Mutual exclusion is needed to show that this increment starts from zero.

`effects` is durable ghost history **since the last purge**. Purge resets it and
advances `epoch`; crash retains both. A different fingerprint cannot replay a
row and no request executes while that row remains stored. After purge, a key
can execute again, including with a different fingerprint. There is no lifetime
at-most-once claim. A replay stores its observed row in the request outcome, so
later purges do not incorrectly invalidate old response observations.

The protocol has two actual mutated step relations (`BrokenStep` and `ReplayBrokenStep`, each extending the ordinary
relation by one faulty transition): bypass unique ownership, and return a different replay
response. Their theorems construct reachable bad states. The first trace has
eight actions: begin 0, claim 0, begin 1, bad claim 1, capture 0, capture 1,
commit 0, commit 1; two durable effects occur without a purge. The replay trace
has six actions: begin, claim, capture, commit, begin retry, corrupt replay.
The old `doubleCommitMutation` comment was wrong: removing its redundant guard
alone would not have produced the claimed bad state. Those old witnesses and
the single-phase model have been replaced, not counted as proof evidence.

## M1 source map and limitation

`beginImport` abstracts `mirror.ts:849–868`; `commitWrite` abstracts a distinct
write such as `store.ts:2598–2605`. The timestamp branch of `finishImport`
abstracts `store.ts:2381–2390`'s `not (current.updatedAt > base)` condition.
The actual code performs SELECT then UPDATE without `FOR UPDATE`; this model
still combines the guard and update into one step. That omission is explicit in
`OPEN.md`. No theorem here proves safety through that production gap.

The version branch is a **hypothetical atomic CAS**, not production behavior.
`version_no_unbased_overwrite` follows definitionally from the equality guard
and earns no M1 assurance credit. The three-action equal-timestamp witness is
still useful as a model counterexample: begin import at version 0/stamp 0,
commit version 1/stamp 0, finish import with receipt `(0,1)`. The executable and
registry retain the explicit model-only `KNOWN VIOLATION M1` label.

## Authorization source map and caller contracts

| Lean | TypeScript (`packages/sdk/src/authorize.ts`) |
|---|---|
| `Principal`, `Entry`, `Context` | 36–79 and principal type: normalized decision inputs. |
| `entryMatches`, `matchAcl` | 114–137: subject precedence, JWS/PAT eligibility and highest matching grant. |
| `scopeRead` | 140–159: visibility and guest floor. |
| `authorize`, `claimedDecision` | 177–238: legacy short circuit and claimed permission/reason precedence. |
| `WellFormedEmail` | 74–79, 95–104: obligation of the caller's `isEmailAuthoritative` computation, not assumed globally. |

Opaque natural IDs preserve equality, with already-lowercased email IDs.
Empty ACL subject/email fields and principal email normalize to absence because
the source checks truthiness; defined empty owner/issuer values stay distinct
from absence. Unverified/synced/anonymous origins collapse to `Via.other`.
The pure recursive ACL fold preserves grant precedence, not execution cost.

**`none == none` matches.** With `emailAuthoritative=true`, matching email IDs,
and both entry issuer and configured authority absent, the transliterated
`entryMatches` returns true, just as TypeScript equality does. The entry-level
wrong-issuer lemma does not prohibit that case. The missing-issuer decision law
therefore explicitly takes `WellFormedEmail`. Proving that the store builds this
context correctly is open. No hidden global well-formedness assumption is added
to A1 or A5. A3's four hypotheses are enumerated in the scope table above.

Authorization seeded outputs and bypass examples are called **non-triviality
witnesses**, not reachable protocol mutants. Dormant-role normalization is
removed entirely from the proof results; it belongs to `resolveMemberRole`.
