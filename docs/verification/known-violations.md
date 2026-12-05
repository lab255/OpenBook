# Known violations

Defects found by verification and not yet fixed. See
[the design](README.md#35-known-violations) for the policy. Each row has a test
named `KNOWN VIOLATION <ID>` that asserts the counterexample still exists and
fails when it stops existing.

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|

| M1 (Lean model only) | Timestamp guard permits an import to overwrite a version it was not based on. | `beginImport(baseVersion=0, stamp=0) → commitWrite(version=1, stamp=0) → finishImport(receipt=(0,1))`; three actions, with writer commit between import start and finish. | `verification/lean/OpenBook/MirrorGuard.lean:timestamp_counterexample`; executable test `KNOWN VIOLATION M1 equal timestamp model` in `verification/lean/Main.lean`. This proves the abstract guard counterexample, **not** a concurrent reproduction against Postgres/PGlite. | Decide on an atomic monotonic-version guard; VER-2 must establish real-code conformance. An equal timestamp does not imply an unchanged version. |

The M1 entry is a confirmed mathematical counterexample to the modeled guard.
It does not claim a new L2/L3 result or a confirmed production execution.
