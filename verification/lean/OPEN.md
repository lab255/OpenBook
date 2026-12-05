# Open obligations (outside the build)

These are not proved and must not be counted as completed catalogue invariants.

1. **C8 encoding/conformance.** Establish ASCII base-62 string ordering equals
   `LexLT`, validation exceptions match, and `keyBetween` digit-list results
   match TypeScript. The digit-list core's finite/open upper endpoint laws are
   included; `keysBetween` ascending for all counts and JavaScript bitwise-count
   limits are not. The invalid finite-upper empty case is only totalization.
2. **Enumerator correctness/agreement.** Prove soundness and fixed-point
   completeness of `enumerate`; implement canonical state serialization and
   TypeScript's 64-bit XOR/FNV digest, then compare protocol twins at common
   bounds. The executable checks a two-state library fixture, not protocol
   agreement. VER-7 owns the cross-language agreement gate.
3. **W5 conformance and retained-key scope.** Bind SQL locking/atomic commit,
   successful response serialization, fingerprint equality and durable effects
   to the model. Prove no duplicate publish/version across real retries; add
   real persisted-only reload scenarios. Model garbage collection explicitly
   before extending at-most-once beyond retained ledger entries. Ghost durable
   effect count is not a database column. No fairness/liveness claim is made.
4. **M1 production reproduction.** The timestamp-equality counterexample is a
   proved model trace. Concurrent production reproduction and conformance are
   VER-2 work. The safe theorem assumes a monotonic counter plus atomic CAS;
   production currently uses timestamps and separate SELECT/UPDATE statements.
5. **A1–A5 encoding and context conformance.** Bind opaque identifiers, lowercase
   email equality, empty identifier truthiness and caller context resolution to
   TypeScript. Guest and dormant-role laws are conditional on normalization,
   not assertions for arbitrary forged contexts. Route enforcement is excluded.

No L4 is claimed: L3 conformance plus model agreement is required by the design.
