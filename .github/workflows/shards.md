# PR coverage at 0ea63c07

The server comparison uses the file arguments in the old VER-1, convergence,
access and timing steps, plus the PG config's discovery glob. The exact new
membership is in `server-shard.mjs`. From `packages/server`, run
`node ../../.github/workflows/server-shard.mjs writes list` for example.
For mixed groups the normal list prints first, then the large list.
For trashScale the listing prints individual cases. The routes group
takes both 10,000-row fixtures (12 cases). Scale runs the complement
(14 cases). Each fixture keeps its own setup, six operations and teardown.
Mirror also runs trashSparse, trashSmallOperation and trashBulk.
Collaboration durability takes trashDominated, autoExpiry and migrations.

| Configuration | Old distinct files | New | Membership |
| --- | ---: | ---: | --- |
| Server PGlite, normal | 57 | 54 | VER-1 ∪ access ∪ projection ∪ timing, less the three measurements below |
| Server PGlite, larger bounds | 7 | 7 | pageRevision, its review, rounds 3 and 7, pageRestoreLineage, pageContent, pageJsonShapes |
| Real Postgres | 10 | 10 | All src/**/*.pg.ts including pageRevisionCost |
| UI default | 366 | 366 | 182 + 182 + BlockPageDocument + blockMoveFuzz (R5 and its complement) |
| UI larger bounds | 12 | 12 | Same ten block/canvas and two saver files |
| UI viewer model | 10 | 10 | Same separate config |
| Playwright excluding @flaky | 437 tests | 437 tests | Same sorted Chromium test list, five whole-file partitions |

Round 4 and revisionBaseline do not read OPENBOOK_VERIFY_LARGE, even through
helpers. Both run once. Access owns accessInventory and accessTrash. The
former timing step's unique correctness cases (round 2, revisionWatermarks
and normal pageJsonShapes) still gate. Only pageRevisionCost,
pageRevisionDecodeCost and revisionScale on PGlite are left to nightly
verify, whose recursive server test already includes them.

Verify, SDK, app and MCP keep their package commands. Run
`node .github/workflows/package-tests.mjs --check` to check pnpm workspace
membership against those filters and the three separately sharded packages.
New packages with test scripts or conventional test files need a PR job. The other server
gates, Chromatic and Lean retain their selectors. New normal server
files must be assigned explicitly (checked against the original tree in
the scale job). Vitest discovers new UI and PG files and the browser split
discovers new specs with a default weight.

## Timing inputs

Main runs 51300166076 and 51300166124 supplied file durations and Playwright
blobs. The original six server groups sum to 219–248 seconds each before setup.
PG groups sum to 143, 167 and 249 seconds. The browser groups total
333–395 test seconds each across two workers, including retries.

Timeouts use four successful runs per workflow where available. Access
took 320–411 seconds before splitting. Nightly browser shards peaked at
460 seconds and merge at 34 seconds. Recent nightly verify failures ran
72–85 minutes, with one cancellation at six hours. Successful release
plans took up to 35 seconds, preflight 5 seconds, tagging 34 seconds,
npm 66 seconds and desktop builds 12.5 minutes. The available runtime
prepare and release jobs took 9 and 12 seconds.

The reference PR combines those main jobs with the PR-only jobs from run
51296732314. It excludes path-dependent Lean and release. The resulting
baseline is 95.6 runner-minutes and 16.3 minutes elapsed.

## Server timing after review

PR runs 51332566848 and 51335481120 and their access runs 51332566660
and 51335481105 supplied the following job seconds. The first run predates
the trashScale split. Estimates transfer the measured file costs between
jobs, allowing for the slower of the two samples.

| Job | First | Second | Estimated slow run |
| --- | ---: | ---: | ---: |
| Revisions | 231 | 431 | 261 |
| Collaboration durability | 62 | 58 | 232 |
| Mirror | 99 | 115 | 221 |
| Writes | 237 | 289 | 276 |
| Scale | 425 | 146 | 245 |
| Access agents | 178 | 323 | 255 |
| Access routes | 151 | 289 | 264 |

The server matrix allows 13 minutes for the 431-second maximum and access
allows 10 minutes for 323 seconds. Mirror and collaboration each allow
8 minutes for the extra files. All limits cover at least 1.8 times the
observed job durations in these runs. No runner was added.

## Browser coverage

At `911193db`, Playwright listed 71 tests with `--grep @p1` before filtering.
None matched `@flaky`. The five shard lists contained 18, 15, 17, 7 and 14
of those IDs respectively. Their union covered all 440 non-flaky IDs exactly once.

`browser-shard.mjs` discovers the default Playwright config's spec and test
files recursively under `packages/web/e2e`. It assigns each file to one shard,
including new files without recorded timings. Every test in a selected file
runs unless it matches `@flaky`, regardless of priority. For a local subset,
run `pnpm --dir packages/web run test:e2e:core`.

`new-page` runs in WebKit too. Only the shard with it installs WebKit, in steps of its own, and
the browser comes from a cache of its own. The nightly run is split by Playwright, so there each
shard first lists its tests to see whether WebKit is among them.

## Access and identity suites

These 35 suites guard who may do what. The access workflow runs them in four groups of
their own: `pages`, `people`, `callers` and `credentials`. `ableOidc`, `agentTokens` and
`invitationNotice` moved there from `shapes` and `revisions`. The others ran only at
night before.

`people` and `callers` each took about 420 seconds of test time on a busy Mac, and
`credentials` about 480 at a higher load. CI needed roughly half the local time for
suites measured in both places, so a group should take 210 to 260 seconds plus about
35 seconds of setup. The longest server group, `writes`, took 277 to 374 seconds in
recent runs.

`pages` was split from `people` when that group took 380 to 560 seconds and once passed
its limit of 10 minutes with every test green. From the timings of main 52940206564, the
two have about 230 and 200 seconds of tests.
