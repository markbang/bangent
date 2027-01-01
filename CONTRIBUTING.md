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

Start with the behavior that could break. If an existing check would catch it, run that check rather than adding another. A refactor that preserves behavior should leave the test intact.

- **Integration (default):** exercise the public API with real components. [`boot()`](packages/server/test/helpers.ts) provides a signed-in app, real storage and Pi on a stub model in a temporary directory. For client/server flows, route the real client to `app.fetch(new Request(...))`. To test recovery, drop a response after the server accepts the request instead of reimplementing the server in a mock.
- **Unit:** isolate rules with many meaningful inputs, such as replaying session events or scheduling across daylight saving changes. Use small, known input/output examples. If the test needs a replica of another module, integrate that module instead.
- **Browser:** use Playwright for risks that need a browser, such as focus, scrolling or retrying an upload from the composer. Keep helpers simple and assert what the user can observe. Avoid repeating the entire API test matrix.
- **Structural:** use types, lint or an import guard for architecture rules. `bun scripts/check-server-boundary.ts` checks that client code does not import server-only modules and runs as part of `bun run test`.

Playwright runs with a stub model in a temporary project directory on every pull request and push to `main`. CI runs lint, typecheck, build, tests and Playwright E2E in parallel, and splits the unit/integration tests into three shards balanced by the previous run's recorded file times. `bun test --shard=1/3` runs one shard locally.

## Commits and pull requests

- [Conventional commits](https://www.conventionalcommits.org/en/v1.0.0/).
- One change per PR; keep unrelated changes out.
- CI must be green before merge.
- State the blast radius and how to roll back.
- Attach evidence: commands run, key output, and screenshots for visual changes.

## Bangent Node releases / npm 发布

[Publish bangent-node](https://github.com/markbang/bangent/actions/workflows/npm.yml) uses [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/). In [package settings](https://www.npmjs.com/package/bangent-node/access), bind **GitHub Actions** once: owner `markbang`, repository `bangent`, workflow filename `npm.yml`, environment `npm`. Allow **npm publish**; separate dist-tag access and npm secrets are unnecessary. Restrict that GitHub environment to the `main` branch.

在 [npm 包设置](https://www.npmjs.com/package/bangent-node/access) 中一次性绑定 **GitHub Actions**：用户 `markbang`、仓库 `bangent`、工作流文件名 `npm.yml`、环境 `npm`。允许 **npm publish**，无需授权单独管理 dist-tag，也不需要配置 npm 密钥。GitHub 的 `npm` 环境只允许 `main` 分支部署。

Bump `packages/node/npm/package.json` in a PR. Wait for the `main` push CI to pass. Run the workflow on `main` with that exact version. It verifies the tarball tested by CI on the same commit; only `publish=true` allows the separate OIDC job to publish it with provenance. No Git tag or rebuild. After an ambiguous result, check the public registry before any retry.

通过 PR 更新 `packages/node/npm/package.json`，等 `main` 的推送 CI 全绿后，在 `main` 上填入相同的版本号运行工作流。默认只演练；只有指定 `publish=true`，独立发布任务才会用 OIDC 发布同一提交已测试的包并附带来源证明。不打 Git 标签、不重新构建。若结果不明，先查 npm 公开状态，不要盲目重试。

```sh
gh workflow run npm.yml --ref main -f version="$version"                    # Dry run / 演练
gh workflow run npm.yml --ref main -f version="$version" -f publish=true    # Publish / 正式发布
```

## Container releases / 镜像发布

[CI](.github/workflows/ci.yml) runs `image-check` without pushing on `main` and PRs touching container inputs. Require green PR and `main` checks, independent approval of the version and full commit, and an unused version (no tag, image or release, including drafts). Push **one lightweight `vX.Y.Z` tag** on that commit. Only that natural run may push the three version tags. Never write GHCR `latest`, rerun, complete a partial set or reuse an aborted tag. `unknown blob` is client output, not a diagnosed cause.

`main` 和改动容器输入的 PR 都执行不推送的 `image-check`。PR 和 `main` 全绿、版本号及完整提交独立获批、查重确认标签、镜像和发布（含草稿）都不存在后，只推一次该提交的 `vX.Y.Z` 轻量标签。只有这次自然运行可写三个版本标签。永不写 GHCR `latest`，不重跑、不补推、不复用中止的标签。`unknown blob` 是客户端输出，不是已确认的根因。

Wait for first-attempt success including `images` and `readback`. All three packages must be public. A fresh runner compares anonymous reads of every layer and config with the push receipts, then pulls by digest and repeats the Compose smoke test. CI **cannot publish a Release**. From a clean approved checkout with Python 3.10+ and current `gh`, supply the tag run ID, approved version and full SHA, and a reviewed bilingual notes file:

等标签首次全绿（含 `images` 和 `readback`）。三个包必须分别公开。新 runner 匿名读回所有层和配置，核对推送回执，再按摘要拉取并重做 Compose 联测。CI **不能公开 Release**。在获批提交的干净检出中，用 Python 3.10+ 和新版 `gh`，指定标签运行 ID、获批版本与完整 SHA、审过的双语说明文件：

```sh
set -eu
dist=$(mktemp -d)
gh run download "$run" -R markbang/bangent -n web-release -D "$dist"
gh release create "$version" -R markbang/bangent --draft --verify-tag --target "$sha" \
  --title "Bangent $version" --notes-file "$notes" \
  "$dist/docker-compose.yml" "$dist/env.example" "$dist/images.json"
```

Use the numeric draft ID. The read-only review checks the refs, CI, registry, approved source, notes and exact draft downloads. Stop on any error. Have an independent reviewer check the evidence and explicitly approve **that fingerprint**. A tag is not approval. Never pipe the output to publication.

使用草稿数字 ID。只读复验会核对引用、CI、仓库镜像、获批源文件、说明及草稿附件下载。任一失败即停。请独立复核人核对证据并明确放行**这次指纹**；打标签不等于放行。禁止把输出自动传给发布命令。

```sh
python3 deploy/review.py "$version" "$sha" "$draft_id" "$notes"
```

Only after separate approval, manually repeat with `--publish-approved "$approved_fingerprint"` to recheck and promote that same draft. Verify public Latest, notes and all downloads anonymously. On ambiguous results inspect public state, never retry.

仅在另行获批后，手动在上条命令末尾加 `--publish-approved "$approved_fingerprint"`，复验并公开同一草稿。匿名核实正式 Latest、说明和全部附件。结果不明先核实公开状态，不重试。

## Decisions

[`docs/architecture.md`](docs/architecture.md) is how the system works now; keep it true when a change moves a boundary. [`docs/decisions/`](docs/decisions/README.md) records why, and its index says when a decision deserves a record and how to amend an older one. Measured facts cite how they were measured.

## Dependencies

- Read [`docs/decisions/0001-stack.md`](docs/decisions/0001-stack.md) before adding one.
- Do not add a dependency that duplicates a layer already chosen.
- Pin exact versions.
- Beta upgrades need a spike first (see [`docs/spikes.md`](docs/spikes.md)).
