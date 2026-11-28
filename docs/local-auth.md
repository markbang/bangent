# Local auth

Date: 2026-11-28

How the local server gives Pi an Anthropic credential when `BANGENT_PROVIDER=pi`, and which source to use. Facts about Pi are from Pi 1.6.1 as installed by `bun install --frozen-lockfile`; doc paths are under `node_modules/@earendil-works/pi-coding-agent/docs/` (shown below as `pi docs/…`). No command below printed or stored a real secret.

## Recommendation

1. **Claude Pro or Max token in `ANTHROPIC_OAUTH_TOKEN`**, from `claude setup-token`. No key in any file, and it uses the subscription.
2. **An existing Pi login** through `BANGENT_PI_AGENT_DIR`. Pi keeps it in its own `auth.json` and refreshes it.
3. **An API key** in `ANTHROPIC_API_KEY`. Billed to the API account, and easy to leave in a shell profile.

## How the server picks a credential

A credential saved on the `/settings` page wins over all of the below for its provider and applies to the next chat without a restart; see `docs/decisions/0006-settings.md`. Without a settings file the environment alone decides, as follows.

`apps/web/server/local/provider.ts` (`anthropicProvider`) takes exactly one source, first match wins:

| Order | Source | Passed to Pi as |
|---|---|---|
| 1 | `ANTHROPIC_API_KEY` | `ANTHROPIC_API_KEY` |
| 2 | `ANTHROPIC_OAUTH_TOKEN` | `ANTHROPIC_OAUTH_TOKEN` |
| 3 | `ANTHROPIC_AUTH_TOKEN` | `ANTHROPIC_AUTH_TOKEN` |
| 4 | `BANGENT_PI_AGENT_DIR` (absolute; must be a directory with an `auth.json`) | `PI_CODING_AGENT_DIR` |

Pi's environment is otherwise an allowlist with a private `HOME` (`docs/design/runtime.md` §9.7), so nothing else of the server's environment or home reaches it. The server never reads, copies or writes a credential; it checks only that `<agent-dir>/auth.json` exists. `/api/config` and the startup line name the source (`credential`), never its value. A `BANGENT_PI_AGENT_DIR` that is set but unusable is an error even when an environment credential is also set.

## Sources in Pi 1.6.1

**Environment.** `pi docs/providers.md` lines 20–33: "Use an API key from the environment", the table row `| Anthropic | ANTHROPIC_API_KEY |`. Line 69: "Anthropic also recognizes `ANTHROPIC_OAUTH_TOKEN` as an API credential and `ANTHROPIC_AUTH_TOKEN` as bearer authentication." A credential containing `sk-ant-oat` is sent as `Authorization: Bearer` with Claude Code identity headers (`node_modules/@earendil-works/pi-ai/dist/api/anthropic-messages.js` lines 874–908).

**Claude Pro or Max token.** `pi docs/containerization.md` lines 88–98: "Use a Claude Pro or Max token … Generate the token with `claude setup-token` on a machine with Claude Code", then supplied as `ANTHROPIC_OAUTH_TOKEN`. Claude Code here:

```
$ claude --version
2.1.331 (Claude Code)
$ claude --help
  setup-token                           Set up a long-lived authentication token
                                        (requires Claude subscription)
```

`claude setup-token` is interactive and was not run here. Paste its token with `read -rs ANTHROPIC_OAUTH_TOKEN && export ANTHROPIC_OAUTH_TOKEN`, which neither echoes it nor puts it in shell history.

**Pi login.** `pi docs/providers.md` lines 5–18: `/login` signs in by OAuth or API key and "saves the resulting credential in `auth.json`"; line 18: "`auth.json` can contain API keys and OAuth tokens. Keep it private and do not commit it." `pi docs/cli.md` lines 305–314: `pi auth login <provider>` logs in from the terminal ("It requires an interactive terminal"); `pi auth logout <provider>` removes it. `pi docs/configuration.md` line 9: the agent directory is set with `PI_CODING_AGENT_DIR`; line 17: `<agent-dir>/auth.json` holds "Saved API keys and OAuth credentials". `pi docs/environment-variables.md` line 81: the default is `~/.pi/agent`. The credential stays in the user's own agent directory, outside the repository.

**Reusing it.** The server runs Pi with a private `HOME`, so Pi would not find `~/.pi/agent` on its own. `BANGENT_PI_AGENT_DIR="$HOME/.pi/agent"` points Pi at it. Pi then reads `auth.json` and writes its own files there; with an agent directory holding only `auth.json`, a run left `auth.json` unchanged and added `models-store.json`. The agent directory also holds user-level `settings.json`, `AGENTS.md` and `SYSTEM.md`, which Pi applies (`pi docs/configuration.md` lines 13–20); point at a separate directory to keep them out.

**Secret manager.** `pi docs/providers.md` lines 73–86: a key in `auth.json` may be `"!command"`, for example `"!security find-generic-password -ws 'anthropic'"`, which Pi runs when the key is first needed, so the resolved key is never written to disk. This works with `BANGENT_PI_AGENT_DIR`.

## Checks

```
$ node <pi>/dist/bundle/cli.js --version            # private empty HOME
1.6.1
$ pi auth check --provider anthropic --json          # nothing configured
{"status":"not_ready","provider":"anthropic","reason":"credentials_not_configured"}
exit 1
$ ANTHROPIC_OAUTH_TOKEN=<placeholder> pi auth check --provider anthropic --json
{"status":"ready","provider":"anthropic","authType":"api_key"}
exit 0
```

`pi auth check` only looks at configuration; `ready` does not mean the credential is valid. `bun run pi:check` sends one real prompt:

```
$ bun run pi:check                                   # no source set
ANTHROPIC_API_KEY: missing
ANTHROPIC_OAUTH_TOKEN: missing
ANTHROPIC_AUTH_TOKEN: missing
BANGENT_PI_AGENT_DIR: unset
pi:check: no Anthropic credential is configured: set ANTHROPIC_API_KEY, ANTHROPIC_OAUTH_TOKEN (from `claude setup-token`) or ANTHROPIC_AUTH_TOKEN, or set BANGENT_PI_AGENT_DIR to a Pi agent directory with a login (`pi auth login anthropic`).
No network request was sent.
exit 0
```

## Failure modes

| Case | What you see | Fix |
|---|---|---|
| No source set | Startup: `bangent provider: pi is unavailable: no Anthropic credential is configured: …`; `/api/config` `error` the same; each chat streams `Pi is unavailable: …` and no reply. Never the fake provider. | Set one source, restart. |
| Invalid API key, or an invalid or expired OAuth token | The request reaches Anthropic and fails: `401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}, …}` (observed with a fake key and a fake `sk-ant-oat01-…` token through `pi:check`). In the chat: the error part carries that text; `/api/config` `error` shows it until a run answers. | New key, or rerun `claude setup-token`. |
| Pi login absent or expired | `No API key found for anthropic. Use /login …` (observed with an agent directory whose `auth.json` is `{}`): chat error and `/api/config` `error`. | `pi auth login anthropic`. |
| `BANGENT_PI_AGENT_DIR` relative, missing, or without `auth.json` | Startup: `pi is unavailable: BANGENT_PI_AGENT_DIR … is not a directory` / `has no auth.json`; same in `/api/config` and the chat. Checked before Pi starts, because Pi would otherwise create the directory and an empty `auth.json` silently. | Fix the path or log in. |
| `claude setup-token` unavailable | No Claude Code, or no Pro or Max subscription (`--help`: "requires Claude subscription"). | Use a Pi login or an API key. |

`bun run pi:check` reports the same failures with Pi's stderr and a non-zero exit, before you start the server.
