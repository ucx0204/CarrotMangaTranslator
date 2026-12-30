# Test suite optimization, October 2026

This change preserves application behavior, coverage thresholds, platform coverage,
and the capacity/recovery integration scenarios. It does not disable test isolation
or increase the macOS worker limit, which protects against prior heap exhaustion.

## Verification ownership

| Previous check                                                 | Retained verification                                                                                                                                                                      |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mcpChapterDeletionCatalog.test.ts`                            | `mcpExchangeRetentionRecords.test.ts`: chapter page bounds, non-downloadable metadata, and the shared kind matrix                                                                          |
| `mcpContextRetentionContracts.test.ts`                         | Same file: context bounds including fractional/oversized input, all four public list descriptors, and legacy page bounds                                                                   |
| `mcpResearchBatchRetentionIndex.test.ts`                       | Same file: zero-page research records, unknown kinds, and shared legacy/context bounds                                                                                                     |
| Exchange raster page floor                                     | Same file: raster and text MIME page floors in one table; output payload/source-binding checks remain separate                                                                             |
| `rendererCustomSelectCoverage.test.ts`                         | `check-maintainability-policy.cjs`: the same tag prohibition over all renderer `.ts`/`.tsx`, including UI primitives; cannot be accepted through a baseline update                         |
| Exact motion durations, scale factor, delay and CSS whitespace | Removed cosmetic implementation assertions; reduced-motion, clipping/scaling exclusions and layout-size tweening guards remain in `uiMotionCss.test.ts`                                    |
| Repeated research search setup                                 | `searchEvidence` within the original evidence suite; preserves query, credits and every result field. Three character correction cases use named table rows with the original expectations |

The 50-page workflow, 35 sequential child edits, 512-job compaction/replay, ownership,
revocation, cancellation, transaction failure and recovery tests remain intact.

## Execution changes

- The native PNG boundary fixture retains decoded pixels and lazily encodes each
  image once. Crop uses independent pixels directly. Each PNG result is a copied
  buffer. A characterization test checks byte parity, pixels, alpha, nested crop
  coordinates and mutation isolation.
- Native CLI probes reuse successful results only within one invocation, keyed by
  executable path, ordered arguments, full sorted environment and timeout. Failed
  or interrupted probes are not reused. Every preset still constructs and checks
  its flags, asserts the result, and records evidence; reused logs point to the
  original probe log. Prepared published binaries are immutable during the run.
- Check caches Cargo registry/git sources and the relevant native target folders.
  Keys separate OS, architecture, runner image, Rust compiler identity, manifests,
  lockfiles, build scripts/options and Rust source. Source changes can restore the
  matching dependency cache; Cargo still rebuilds and all capability/tests run.
- UAC Acceptance's duplicate full-check job runs only for its dedicated branch
  push. PRs receive the full suite from Check. Both packaged installer smoke paths
  remain in UAC Acceptance.

## GitHub test sharding

Check now runs four isolated test runners per OS in parallel with static checks,
the application build, Electron smoke checks, and native CLI/runtime validation.
Each macOS test runner still uses one Vitest worker and the existing 4 GiB heap
limit. Windows also uses one worker per runner after both four- and two-worker CI
runs exposed disk contention in durable transaction/recovery tests. The 32-action
recovery, chapter-move and workflow completion deadlines remain unchanged. The four
test runners still execute concurrently; local defaults are unchanged. No test is selected by
changed paths; every discovered test file runs on both platforms, with only the
existing platform skips.

HTTP export completion and the queued context-edit watchdog use the existing
10-second asynchronous fixture budget rather than assuming real file transactions
finish within one or two seconds. They return as soon as the operation finishes;
all completion, ownership, lease-release and persisted-result assertions remain.

The existing required job names, `windows-check` and `macos-arm64-check`, are the
final gates. They fail unless their build job and every test shard succeeded.
Before Vitest merges the four blob reports, Check verifies their commit, platform,
architecture and SHA-256, and compares their combined file inventory with a fresh
`vitest list --filesOnly`. Missing, duplicate, stale and extra files are errors.
The merged report is checked against the same inventory again. Coverage thresholds
are deferred only in shard subprocesses; the merge enforces the unchanged global,
per-file and production-cleanup coverage floors.

### Cancellation of a superseded Check

When a newer push or manual Check replaces an older run on the same branch,
the older Windows and Apple Silicon merge jobs can stop. GitHub
[re-evaluates job conditions during cancellation](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-cancellation).
An unconditional `always()` could keep a cancelled run waiting for an Apple
Silicon runner. Both gates use `!cancelled() || github.event_name == 'pull_request'`.
This [status condition](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#always)
still runs the gate after a build or test failure. The first step requires
both results to equal `success` before checkout, setup and coverage merging.

Pull requests keep their explicit verdict even during cancellation because
[a skipped required job can report success](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-jobs-with-conditions).
The job names, runner platforms, four shards per OS, coverage thresholds and
diagnostic upload steps are unchanged. A cancelled Check cannot supply release
evidence. `tests/checkPipelineOptimization.test.ts` verifies the policy and
`tests/releaseCheckEvidence.test.ts` covers evidence selection.

Windows briefly denied 6 of 64 directory renames in an isolated reproduction.
All six succeeded on the next attempt after 15ms and every file matched. When
publishing already verified shard reports, Windows `EPERM` can trigger two
more attempts after 15ms and 30ms. Each attempt requires the destination path
to be absent, including symbolic links. A persistent lock or any other
filesystem error stops publication. The workflow and the checks themselves
are never retried by this code.

### Local and distributed checks

`npm run check` and `npm run check:cold` still run all 27 gates locally. CI uses
three explicit parts; passing one part is not a complete Check:

```text
npm run check -- --phase=build
npm run check -- --phase=test --shard=1/4  (also 2/4, 3/4, 4/4)
npm run check -- --phase=merge
```

The setup composite shares locked toolchain setup. Only the build job saves
native/check caches; test runners restore native caches and still build and
validate the import runner. Build checkouts fetch the current revision. Test
checkouts retain commit history with `blob:none` because the coverage scope
regression test compares the current tree with its sealed historical baseline.
The merge job retains full history with `blob:none` filtering because the cleanup
coverage gate compares source paths against its historical baseline commit.

Shard artifacts are scoped to the workflow run and OS. Rerunning a failed shard
replaces its own artifact; unchanged successful shards remain usable at the same
commit. Diagnostic artifacts retain the run attempt and shard number. Wall time
must be measured from workflow start through the final gates, including queues,
setup, transfers and merging; parallelism can increase total runner minutes.

Local validation of the distributed path passed the build/static gates, all four
test shards and the merged coverage gates: 1,329 files, 10,324 passing cases and
nine existing skips. Ten added cases exercise the CI partition and missing/stale/
duplicate shard guards in the existing check test file. No previous case changed
status or disappeared (one existing case embeds a varying timestamp in its name).
No per-file coverage metric decreased; two files recorded slightly higher coverage.

## Measurement

The pre-change reference is successful Check run
[37595355553](https://github.com/ucx0204/CarrotMangaTranslator/actions/runs/37595355553).
Windows/macOS coverage stages took 1040.63/1270.95 seconds and import-runner builds
took 209.51/158.82 seconds. File result durations identify MCP as the largest group,
but sums across parallel workers must not be reported as wall-clock savings.

Compare the same candidate commit on Windows and macOS with a missing native cache
and then a restored cache. Preserve check timing, coverage summary and native CLI
probe artifacts for both. Local timings and fixture microbenchmarks are diagnostic
only, not a substitute for measuring GitHub runner performance.

Local validation on Windows passed all 27 Check gates (386.00 seconds), including
1,329 test files and unchanged coverage totals: statements 85.51%, branches 78.95%,
functions 87.80%, lines 86.70%. The earlier local reference was 356.18 seconds;
this run does not establish a full-suite speed improvement. GitHub native-cache
savings require the cold/restored-cache comparison described above.

## 2026-11-07 environment backup hardware boundary

Release run [42234804347](https://github.com/ucx0204/CarrotMangaTranslator/actions/runs/42234804347)
on `234fb48a` timed out in three environment-backup cases at 45 seconds each;
11,573 other tests passed. The same commit's Windows Check shard passed those
cases in 1,241, 324 and 106 ms. The failing runner did not retain a per-operation
trace, so its exact host-level stall is not established.

The backup tests called real `getAppSettings` / `getDefaultAppSettings`, which
wait for a cached external GPU probe. That process query has no deadline. A
controlled `execFile` that never calls back reproduced exactly the same three
case timeouts before ZIP work could complete. This is an unwanted dependency on
host hardware in backup tests, regardless of which command stalled on that runner.

Only `node:child_process.execFile` is fixed to an asynchronous empty hardware
response in this suite. Real settings normalization, ZIP I/O, checksums, secret
exclusion, restore transactions, corruption rejection and all existing assertions
remain active. No timeout, retry or coverage threshold changed. Production code
is unchanged. Five focused files (backup, safety, files, concurrency and GPU
helpers) passed 58 tests under the CI Node 26.10.0 / one-worker configuration.
The unmodified whole-suite diagnostic was stopped after this independent boundary
reproduction; it is not recorded as a completed verification.

Evidence is retained in `.tmp/backup-gpu-stall-repro.log`,
`.tmp/backup-fixed-boundary.log`, `.tmp/release-backup-node2610.log` and
`.tmp/check-ci-backup-evidence/`. The temporary injected-stall test was removed
from `tests` and retained only in `.tmp`.

## Check and release verification, December 29, 2026

### Formatting and source checks

Prettier still checks the complete eligible inventory. The check command runs
up to three CLI batches at once, with one worker's CPU and memory allowance
reserved when resources permit. The write command stays sequential. The parent
process waits for all active batches before exiting. Only successful checks of
unchanged bytes can supply future cache hits. A failed CLI launch, termination
or nonzero exit still fails the gate.

An isolated Windows snapshot held 6,307 eligible files in 12 batches. With the
content cache disabled, the runner took 94.7 seconds with one worker and 41.1
seconds with three. Keeping the in-progress snapshot unchanged let both runs
report the same 27 formatting issues. These timings measure the CLI batches
after inventory collection. They exclude queueing and other Check stages.

The error-handling, test mock and re-export checks still read every candidate.
They build a syntax tree only when a source can contain a relevant construct.
The re-export check uses the TypeScript scanner for comments, whitespace and
type-only declarations. Unicode escapes always reach the parser. The runtime
loader test also excludes ordinary words such as `required` from its parse
queue. The final decisions still use the existing syntax-tree checks.

The before/after comparison used the same in-memory input for each rule, with
5,545 error-handling candidates, 1,885 test files, 3,124 re-export candidates
and 1,789 runtime-loader candidates. Both versions returned identical results,
including the single expected runtime-loader match. The four scans together
took 6.71–8.31 seconds before and 1.60–1.62 seconds after, over two runs each
in alternating order. A separate comparison of 2,024 spelling, comment,
whitespace and declaration variants per rule also matched.

### Release checks

The Windows and macOS release workflows can use the four completed test
reports from a successful default-branch push Check on their own platform.
`scripts/restore-release-check.cjs` verifies the checkout, repository and
workflow identities, exact commit, architecture, producing jobs and run
attempts. It verifies the downloaded archive digests and the receipt for each
test blob before publishing a complete report set to the local merge stage.
This preserves successful shards from earlier attempts when only failed jobs
were retried.

Missing or expired evidence triggers the complete check. Invalid integrity
evidence stops the release. A verified set still goes through the build,
static and Electron checks, complete test inventory verification, coverage
merge and existing coverage thresholds. The release workflows retain their
platform packaging and publication gates. The local default Check and CI
shard count, isolation and platform rules remain unchanged.
