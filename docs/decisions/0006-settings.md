# 0006 — Settings: provider, model and credential without a restart

Date: 2026-11-28
Status: superseded by 0008

## Context

The provider, model and Anthropic credential came only from the environment (0004), so changing any of them meant restarting the server, and only Anthropic was reachable. Pi 1.6.1 supports many providers through one environment variable each (`pi docs/providers.md`).

## Decision

- **Catalogue.** `apps/web/server/settings/catalogue.ts` lists the offered providers by Pi id, with their auth forms, the variable each form is passed to Pi as, and a short model list taken from `pi --list-models` (Pi 1.6.1, dummy keys, private `HOME`, `PI_OFFLINE=1`): `anthropic` (API key `ANTHROPIC_API_KEY`, subscription token `ANTHROPIC_OAUTH_TOKEN`), `openai` (`OPENAI_API_KEY`), `google` (`GEMINI_API_KEY`), `openrouter` (`OPENROUTER_API_KEY`), `deepseek` (`DEEPSEEK_API_KEY`), and `fake`. Setting each variable alone made `pi --list-models` list exactly that provider id.
- **Settings file.** `<data dir>/settings.json`, beside the SQLite file (`BANGENT_DB`), mode 0600, written to a temporary file, synced and renamed. It keeps one credential per provider. It is never under a workspace (the server refuses to start if it would be) and never in a checkpoint. A damaged file stops the server with its path, never its content.
- **Precedence.** With a settings file: its provider and model; its credential for that provider, else that provider's environment credential (for Anthropic also `ANTHROPIC_AUTH_TOKEN` and `BANGENT_PI_AGENT_DIR`), else unconfigured. Without one: the environment alone, exactly as in 0004. A selected provider without a credential reports the error and every chat streams it; it never becomes `fake`.
- **Hot switch.** Saving, removing a credential or deleting the file picks the provider again. Running Pi hosts are closed; the next chat starts Pi with the new provider, resuming its Pi session. The runtime stays open.
- **API.** `GET /api/providers`; `GET` and `PUT /api/settings`; `DELETE /api/settings/credential`; `DELETE /api/settings`. Answers carry provider, model, auth form, `configured`, `source` (`settings`, `environment`, `none`) and the last error, never a credential or anything derived from one. `/api/config` gains `piProvider`, `model`, `configured` and `credentialSource`.

## Consequences

- The health probe treats a settings credential like an environment one. A selected provider with no credential at all is healthy with `needs-setup: provider pi has no credential: <reason>` (exit 0), so a proxy that routes only to healthy containers still serves `/settings` for the first credential; chats answer with the reason until one is saved. `/api/config` `configured` is false exactly in that case.
- An existing `settings.json` with broader bits than 0600 is made 0600 when the server loads it; if that fails the server stops and names the path.
- The settings page cannot see a credential once saved; replacing it means pasting a new one.
- Anyone who can reach the server can change its credential. The server has no authentication yet; it must stay behind a trusted proxy or on localhost. (Superseded by 0007: settings belong to the owner account, live in SQLite, and need its session.)
