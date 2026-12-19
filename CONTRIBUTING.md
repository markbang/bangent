# Contributing

Read [`AGENTS.md`](AGENTS.md) first. Its product invariants, style and test rules apply to every change.

## Requirements

- Bun 1.5.0
- Node.js 24.22.3 (CI and container baseline; 22.19+ minimum)

The frozen Android emulator QA workflow is the only exception: its fixture still uses Bun 1.4.5. Upgrade it only when emulator runs are authorized again.

## Setup

```bash
bun install --frozen-lockfile
```

## Commands

```bash
bun dev               # development server
bun run test          # unit, integration and structural checks
bun lint              # Bun's native, type-aware JS/TS linter
bun run typecheck     # bun check, all workspaces
bun run build         # production build
bun run test:e2e      # Playwright end-to-end
bun run contrast      # colour contrast check for design tokens
```

Run `bun lint` from the repository root. Bun reads the Cloudflare preset in `oxlint.config.ts` directly; do not add a `lint` script that would shadow it. Use `bun lint --doctor` to inspect the active rules and plugins.

Two differences from Oxlint: Bun 1.5 rejects synchronous values in mixed promise arrays and may report an unawaited `expect.poll` twice.

## Tests

Test observable behavior, not implementation details. Pick the cheapest check that catches the regression.

1. Unit: the session reducer over captured Pi runs, transcript blocks, SQL queries.
2. Integration: call the Hono app directly with `app.fetch(new Request(...))`, with real Pi on the stub model and projects in a temporary directory.
3. Structural: lint and import guards, such as client code not importing server-only modules (`bun scripts/check-server-boundary.ts`, included in `bun run test`).
4. End-to-end: Playwright runs with a stub model in a temporary project directory on every pull request and push to `main`.

Do not write CSS snapshots or UI snapshot tests.

CI runs lint, typecheck, build, tests and Playwright E2E in parallel, and splits the unit/integration tests into three shards balanced by the previous run's recorded file times. `bun test --shard=1/3` runs one shard locally.

## Commits and pull requests

- [Conventional commits](https://www.conventionalcommits.org/en/v1.0.0/).
- One change per PR; keep unrelated changes out.
- CI must be green before merge.
- State the blast radius and how to roll back.
- Attach evidence: commands run, key output, and screenshots for visual changes.

## Container releases / 镜像发布

Wait for the `image-check` job on `main` to pass, then push a stable tag of the form `vX.Y.Z` on that commit. [CI](.github/workflows/ci.yml) runs `image-check` (building the Linux/amd64 `server`, `agent` and `sandbox` targets and testing them together with the Compose template, without pushing) on every push to `main` and on pull requests that modify `deploy/`, `package.json`, `bun.lock` or `.github/workflows/ci.yml`. Only `vX.Y.Z` tag builds publish to GHCR, under the version and `latest`. No personal registry token is required.

For the first public release, enable Actions and package writes for the release job, set **all three packages** to public in GitHub Packages after publication, and verify `docker compose pull` without a registry login. Making the repository public does not by itself make its packages public.

等 `main` 上的 `image-check` 镜像构建与联调烟测通过后，在同一提交上推送 `vX.Y.Z` 格式的正式标签。`main` 的每次推送以及改动 `deploy/`、`package.json`、`bun.lock` 或 `.github/workflows/ci.yml` 的 PR 都会执行无推送的镜像构建与 Compose 启动检查；只有 `vX.Y.Z` 标签流水线在三个镜像联调通过后会发布版本标签和 `latest` 到 GHCR。首次发布请在 GitHub Packages 将三个包分别设为 public，并在未登录 GHCR 的机器验证拉取；仓库可见性与镜像包可见性是独立的。

## Decisions

[`docs/architecture.md`](docs/architecture.md) is how the system works now; keep it true when a change moves a boundary. [`docs/decisions/`](docs/decisions/README.md) records why, and its index says when a decision deserves a record and how to amend an older one. Measured facts cite how they were measured.

## Dependencies

- Read [`docs/decisions/0001-stack.md`](docs/decisions/0001-stack.md) before adding one.
- Do not add a dependency that duplicates a layer already chosen.
- Pin exact versions.
- Beta upgrades need a spike first (see [`docs/spikes.md`](docs/spikes.md)).
