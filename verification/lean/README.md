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
| `ValidDigits`, `NonzeroEnd` | `packages/sdk/src/orderKeys.ts:28–40` | Digits 0–61; positive last digit. Empty lower sentinel is separate. |
| `LexLT` | `orderKeys.ts:43–46` | Strict lexicographic digit-list ordering. ASCII/string encoding correspondence remains open. |
| `roundedMid` | `orderKeys.ts:62–63` | Nonnegative integer `Math.round((a+b)/2)` becomes `(a+b+1)/2`. |
| `above` | `orderKeys.ts:59–68` with `b = null` | Gap to digit 62, otherwise retain the lower head and recurse. |
| `between` | `orderKeys.ts:52–68` | Shared prefix consumed one digit at a time, lower padded with zero; gap, borrow upper head, or extend lower. |
| `keyBetween` | `orderKeys.ts:76–81` | Optional endpoints; this core expects validation by the caller. It does not port exceptions. |

Headline statements:

- `roundedMid_between`: any two natural digits separated by a gap greater
  than one have a rounded midpoint strictly between them.
- `roundedMid_nonzero`: that rounded midpoint is positive.
- `above_greater`: the open-upper result strictly exceeds any lower digit list,
  for arbitrary length.
- `above_nonzero`: the open-upper result never ends in zero.
- `above_valid`: valid base-62 input produces valid base-62 digits.

The `between []` upper case totalizes an invalid input; it is not a claim about
TypeScript's behavior on invalid bounds. Examples exercise padded zero prefixes,
borrowing the upper head, extending the lower tail and upward rounding. Examples
are kernel-checked reductions, **not** exhaustive search or unbounded proofs.
The mutation witnesses replace a strict midpoint with its lower endpoint, and
replace a canonical output with `[0]`; the respective predicates reject them.

The full finite-upper ordering/nonzero theorem, TypeScript conformance, and
`keysBetween` ordering remain open in `OPEN.md`. No L4 is claimed: the design
requires L3 conformance and model agreement in addition to the proof link.
No production source is changed and no production defect is claimed.
