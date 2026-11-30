# Local auth

Date: 2026-11-28

How Pi gets its model and key, and which key to use. Pi's own files configure it (`docs/decisions/0008-pi-agent-config.md`). Facts about Pi are from Pi 1.6.1 as installed by `bun install --frozen-lockfile`; doc paths are under `node_modules/@earendil-works/pi-coding-agent/docs/` (shown below as `pi docs/…`). No command below printed or stored a real secret.

## Where

Pi's agent directory is the platform's (`docs/decisions/0013-pi-in-the-server.md`): `PI_CODING_AGENT_DIR` when the deployment sets it, else the `platform` project under the workspace root: `~/.local/share/bangent/workspaces/platform` by default on Linux, `/workspace/platform` in the container (`docs/decisions/0014-platform-project.md`). It is a normal project; open it from New chat to edit its files with the agent. It is never the server user's own `~/.pi/agent`, and not a project's `.pi/`, which Pi reads as that project's settings. The settings page shows its path.

| File | Holds | Written by |
|---|---|---|
| `models.json` | Providers and their keys (`pi docs/models-configuration.md`) | The settings page, you, or the agent |
| `settings.json` | `defaultProvider`, `defaultModel` and Pi's other settings (`pi docs/settings.md`) | The settings page, you, or the agent |
| `auth.json` | Logins from `pi auth login` | Pi |

Pi runs in the server and reads its environment, as the CLI reads a shell's (ADR 0013): a key Pi reads from the environment (`ANTHROPIC_API_KEY`, …) counts. A change to `models.json` or `settings.json` applies from the next prompt; a running prompt is not cut.

## Edit the platform configuration / 修改平台配置

Settings sets the model a new session starts on, and edits each provider's full JSON entry (base URL, API, models, headers, compatibility) and its key, plus the top-level model overrides. The composer lists the models Pi offers in the session; choosing one switches that session, as `/model` does in the CLI, and leaves the default and other sessions as they are. A session reopens on its own model. Reopen the picker after editing the files. 设置页决定新会话的默认模型和各提供方的 key；输入框切换模型只影响当前会话，和 CLI 的 `/model` 一样，不改默认值。配置变更不打断正在生成的回复。

Settings covers the provider entry and `modelOverrides` as JSON. Fields it does not show, such as the other `settings.json` keys, are edited in the persistent file on the Docker host, not the checkout or `deploy/.env`. From the repository root (or use your active Compose wrapper):

```sh
container=$(docker compose -f deploy/docker-compose.yml ps -q bangent)
workspace=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/workspace"}}{{.Source}}{{end}}{{end}}' "$container")
test -n "$workspace" && sudoedit "$workspace/platform/models.json"
```

`models.json` 管端点、模型列表和 key；同目录的 `settings.json` 管 `defaultProvider` / `defaultModel`。The `platform` project can also be opened in New chat and edited by the agent. 保留文件原属主和 `0600` 权限，不要把 `models.json` 贴到聊天或工单。The workspace's `.pi/` is project configuration, not this platform-wide provider store.

## A built-in provider

One entry: the provider's Pi id and its key.

```json
{ "providers": { "anthropic": { "apiKey": "sk-ant-…" } } }
```

The ids are Pi's (`anthropic`, `openai`, `google`, `openrouter`, `deepseek`, … ; `pi docs/providers.md`). Measured with `pi --list-models`, `PI_OFFLINE=1` and an empty `HOME`: with that file and nothing else, Pi lists Anthropic's models; without it, none.

For Anthropic, the recommended key is a Claude Pro or Max token from `claude setup-token`. Pi sends a key containing `sk-ant-oat` as a subscription token, with Claude Code identity headers (`node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js`, `isOAuthToken`). An API key works the same way and is billed to the API account.

## A compatible endpoint

Ollama, LM Studio, vLLM and proxies are entries with `baseUrl`, `api` and `models` (`pi docs/models.md`):

```json
{
  "providers": {
    "ollama": { "baseUrl": "http://localhost:11434/v1", "api": "openai-completions", "apiKey": "ollama", "models": [{ "id": "qwen2.5-coder:7b" }] }
  }
}
```

Pi counts a provider as usable only with an `apiKey`; a dummy one is fine for an endpoint that ignores it. A proxy for Pi's own requests is `httpProxy` in `settings.json`.

## Key forms

`apiKey` is a literal, `$NAME` or `!command`, resolved in the server's environment as in a shell. The server writes `models.json` 0600 in a 0700 directory and never shows a key: not in an answer, a log line or an error.

## A Pi login

`pi auth login <provider>` keeps a login in `auth.json`; it needs an interactive terminal (`pi docs/cli.md`). Run it against the agent directory, then restart the server:

```bash
PI_CODING_AGENT_DIR="$HOME/.local/share/bangent/workspaces/platform" node node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js auth login anthropic
docker compose -f deploy/docker-compose.yml exec bangent sh -c 'PI_CODING_AGENT_DIR=/workspace/platform node /app/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js auth login anthropic'
```

## Checks

`bun run pi:check` asks Pi which model it starts on, then sends one `Hi` on it. With no model it sends nothing:

```
$ bun run pi:check
agent directory: <workspace>/platform
providers in models.json: none
pi:check: no model is available: add a provider and its key in Settings or in <workspace>/platform/models.json.
No network request was sent.
exit 0
```

With the local fake provider from `scripts/fixtures/pi-rpc/fake-openai.ts` as a `models.json` entry:

```
agent directory: <workspace>/platform
providers in models.json: fake
model: fake/fake-1
elapsed: 656 ms
reply: "ack: Hi"
pi:check: ok
```

## Failure modes

| Case | What you see | Fix |
|---|---|---|
| No usable model | Startup: `bangent provider: pi has no model: no model is available: add a provider and its key in Settings or in <workspace>/platform/models.json`; the same in `/api/config` and in every chat. Never the stub model. | Enter a provider and its key in Settings. |
| `models.json` is not JSON | `<path> is not valid JSON; fix it or remove it`, never its content. The settings page will not write over it (409). | Fix or remove the file. |
| A broken entry | Pi's own words, such as `models.json: Provider "mine": … no "api" specified. Set at provider or model level`. Other providers still work. | Fix the entry. |
| `settings.json` names a model Pi cannot use | `<path> names x/y, which Pi cannot use; it starts on …` | Choose a model in Settings. |
| Invalid or expired key | The request reaches the provider and fails, such as `401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}, …}`. The chat's error part and `/api/config` `error` show it until a run answers or the files change. | A new key, or rerun `claude setup-token`. |
| `BANGENT_PI_MODEL`, `BANGENT_PI_AGENT_DIR` or `BANGENT_PI` set | The server stops at start and names what replaces it. | Unset it. |
