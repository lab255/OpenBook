# Open obligations — not counted as proved

No row earns L4. The proof statements, assumptions and explicit nonclaims are
listed per row in [README.md](README.md).

- **C8:** ASCII/string encoding, validation exceptions, TypeScript result
  conformance and `keysBetween` ordering (including JS bitwise count limits)
  remain open. `keyBetween_correct` proves the optional-bound digit-list core.
- **W5:** the per-request model derives exclusion and per-purge safety, but SQL
  READ COMMITTED/unique-lock conformance, callback/publish/version behavior,
  response/fingerprint encoding, retention-clock predicates and real crash/
  reload tests remain open. The two-attempt implementation limit is abstracted
  by arbitrary fresh request IDs. A different fingerprint may execute after
  purge; a lifetime at-most-once claim would be false. Transaction atomicity and
  database unique-key semantics are trusted, not proved by Lean.
- **M1:** `version_no_unbased_overwrite` is definitional for a hypothetical atomic
  version guard and earns no M1 credit. The current model omits the production
  SELECT/UPDATE gap (`store.ts:2350–2390`, no `FOR UPDATE`). Splitting guard read
  from write and constructing/binding that additional concurrent counterexample
  remains open for VER-2/conformance. The equal-timestamp model counterexample
  does not close this gap, and is not a real Postgres/PGlite reproduction.
- **A1/A2/A3/A5:** bind identifier normalization, caller resolution, principal
  classes and route enforcement to the transliteration. A3 requires a claimed
  owner, unauthenticated principal, no role and no authoritative email.
- **A4 dormant:** **unproved**, owned by `resolveMemberRole` conformance. The old
  `activeRole`/`dormant_grants_nothing` and dormant witness were Lean-only
  constructions and have been removed, not silently relabeled as proofs.
- **A4 email:** absent issuer equals absent authority. With a forged true
  authoritative flag, `none == none` can grant an email ACL. The missing-issuer
  decision theorem requires `emailAuthoritative=true → emailAuthority.isSome`;
  proving that callers satisfy it via `isEmailAuthoritative` remains open.
  The lowercasing and string/undefined equality encoding are also unproved.
- **Enumerator/agreement:** prove enumerator soundness/fixed-point completeness,
  canonical serialization and XOR/FNV state digests; compare Lean and TypeScript
  protocol twins at common bounds. The Boolean fixture is not that agreement.
