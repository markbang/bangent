# 0027 — CI checks run in parallel and test shards follow recorded time

Date: 2026-12-02
Status: accepted

## Context

One `check` job ran lint, typecheck, the tests, contrast, the build and the e2e suite in that order, so every check waited for the slowest one before it: about 78 s of tests alone before Playwright started. Bun 1.4.5 ships `--shard=i/n`, `--timings` and `--update-timings`, which split test files across runners by their recorded durations.

## Decision

- **Four checks run in parallel**: `lint`, `typecheck`, `build`, `test`. `e2e` is its own job too. `check` stays the single required status: it waits for all of them and validates the Compose template, and fails if any needed job did not pass.
- **Structural checks belong to lint**: Oxlint, colour contrast, the server boundary and `bun audit` all inspect the source without running it, so they share one install.
- **Three test shards**, `--shard=${{ matrix.shard }}/${{ strategy.job-total }}`, sized by recorded file time. Each shard reads `.ci/timings.json` from the Actions cache and rewrites it with only its own files. A `timings` job merges the shard files (`scripts/test-timings.ts`) and saves the cache, so a run's layout comes from the previous run's measurements. No timings file is committed; the first run of a branch falls back to Bun's order-based split.
- **The shard count is a constant**, not a measured number: the suite's floor is its slowest file, not its total.

## Consequences

- `packages/server/test/sessions.test.ts` is 26.8 s of the 78 s, so no shard count gets the suite below ~27 s. Three shards on paper land at 37 / 28 / 14 s; measured locally under contention the parallel run took 53 s against 78 s serial.
- Each job pays for its own checkout and install, about 15 s, which is why checks that need no code execution stay together.
- The timings cache is scoped per branch; a pull request restores the base branch's file and saves its own.
- A shard that dies before uploading leaves the other shards' times intact, and the missing files simply fall back to order on the next run.

## Measured

`bun run lint`, `bun run typecheck` clean; `bun test` 212 pass across 35 files in 80 s. Run as three shards, the same 34 files before `scripts/test-timings.test.ts` existed took 53 s wall on a 5-core machine, against 78 s serial.
