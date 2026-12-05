# Known violations

Defects found by verification and not yet fixed. See
[the design](README.md#35-known-violations) for the policy. Each row has a test
named `KNOWN VIOLATION <ID>` that asserts the counterexample still exists and
fails when it stops existing.

| ID | Invariant | Shortest counterexample | Reproduction | Decision needed |
|----|-----------|-------------------------|--------------|-----------------|

| C1-MOVE | C1 structural uniqueness (replicas still converge) | Two clients share `a`; both `moveBlock(a, root, end)` before delivery; exchange both updates → two live `a` clones. First duplicate after three events (two moves + one delivery); four events complete delivery. | `packages/ui/src/blockeditor/__tests__/blocks.conformance.test.ts` | Decide conflict semantics for clone/delete reparenting and stable IDs. No fix here. |
| C1-TABLE-PROJECTION | C1 server/client projection parity | Seed a 2×2 table; `tableMoveRow(first, 1)`; encode on server → physical row order in JSON, render order on client. One local operation; no race required. Binary reload agrees with the client, not the server's stored JSON. | `packages/server/src/blockProjection.conformance.test.ts` | Share or align table render-order projection, including cells/spans. No fix here. |
| C1-CANVAS-PROJECTION | C1 server/client projection parity | Persist one valid canvas stroke with the client codec installed: client JSON has `pointArity: 2`, server JSON omits it. Binary reload restores the client projection. No race or edit required after seeding. | `packages/server/src/blockProjection.conformance.test.ts` | Align server projection with the registered canvas codec; preserve defensive validation. No fix here. |
