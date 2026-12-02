# Contributing

Read [`AGENTS.md`](AGENTS.md) first. Its product invariants, style and test rules apply to every change.

## Requirements

- Bun 1.4.5 (1.4 line)
- Node.js 22.19 or newer

## Setup

```bash
bun install --frozen-lockfile
```

## Commands

```bash
bun dev               # development server
bun test              # unit, integration and structural checks
bun run lint          # Oxlint with the Cloudflare preset
bun run typecheck     # bun check, all workspaces
bun run build         # production build
bun run test:e2e      # Playwright end-to-end
bun run contrast      # colour contrast check for design tokens
```

## Tests

Test observable behavior, not implementation details. Pick the cheapest check that catches the regression.

1. Unit: the session reducer over captured Pi runs, transcript blocks, SQL queries.
2. Integration: call the Hono app directly with `app.fetch(new Request(...))`, with real Pi on the stub model and projects in a temporary directory.
3. Structural: lint and import guards, such as client code not importing server-only modules.
4. Nightly: one end-to-end run with a stub model in a temporary project directory.

Do not write CSS snapshots or UI snapshot tests.

CI runs lint, typecheck, build and the tests in parallel, and splits the tests into three shards balanced by the previous run's recorded file times. `bun test --shard=1/3` runs one shard locally.

## Commits and pull requests

- [Conventional commits](https://www.conventionalcommits.org/en/v1.0.0/).
- One change per PR; keep unrelated changes out.
- CI must be green before merge.
- State the blast radius and how to roll back.
- Attach evidence: commands run, key output, and screenshots for visual changes.

## Container releases / 镜像发布

Wait for the image check on `main`, then push a stable tag of the form `vX.Y.Z` on that commit. [CI](.github/workflows/ci.yml) builds the Linux/amd64 `server`, `agent` and `sandbox` targets and tests them together with the Compose template. Only tag builds publish to GHCR, under the version and `latest`. No personal registry token is required.

For the first public release, enable Actions and package writes for the release job, set **all three packages** to public in GitHub Packages after publication, and verify `docker compose pull` without a registry login. Making the repository public does not by itself make its packages public.

等 `main` 上的镜像检查通过后，在同一提交上推送 `vX.Y.Z` 格式的正式标签。三个镜像一起通过启动检查后，才会发布版本标签和 `latest`。首次发布请在 GitHub Packages 将三个包分别设为 public，并在未登录 GHCR 的机器验证拉取；仓库可见性与镜像包可见性是独立的。

## Decisions

Record decisions in `docs/decisions/NNNN-title.md`. Measured facts cite how they were measured.

## Dependencies

- Read [`docs/decisions/0001-stack.md`](docs/decisions/0001-stack.md) before adding one.
- Do not add a dependency that duplicates a layer already chosen.
- Pin exact versions.
- Beta upgrades need a spike first (see [`docs/spikes.md`](docs/spikes.md)).
