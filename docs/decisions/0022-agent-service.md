# 0022 — Run Pi in a private agent service

Date: 2026-11-30
Status: accepted

`server` is the only public entry point. It owns the web UI, auth, owner/CSRF checks and the public HTTP contract. It streams authenticated requests to one private `agent` over HTTP, replacing browser credentials with a service credential and a verified owner ID. The agent scopes queries to that owner. The browser SDK, SSE records and cursors do not change.

`agent` owns Pi, extensions, settings, projects, attachments, live session hosts, event buffers and run recovery. An API restart disconnects subscribers but does not dispose hosts or change their epoch. Only an agent restart runs the recovery described in ADR 0020. When the agent is offline, the API returns 503 for authenticated chat operations; setup, sign-in and the public health probe stay available. `sandbox` still executes tools as in ADR 0019. The platform extension calls the public API, including from sandbox commands with a scoped key, not the private agent endpoint.

This amends the process topology in ADRs 0013 and 0019. It isolates deployments and runtime failures, not mutually untrusted agents. The two trusted services retain the existing SQLite WAL database and `/data` volume to preserve accounts, chat ownership and atomic adoption of legacy rows. They run on one host, with one agent replica. Only agent and sandbox mount the workspace, both read-write; the platform project is mounted like any other (ADR 0025). Browser credentials and the internal service credential are never forwarded to sandbox. In Compose, default platform keys are derived from a deployment secret, not rotated by a server restart (amends ADR 0021).

**Verify:** `bun scripts/smoke-isolation.ts` starts all three entry points on loopback, restarts only the API during a streaming reply, then stops the agent and checks account and chat availability.

**Rollback:** Stop the three services without deleting volumes, restore the previous checkout and Compose file, and start the previous services. No schema, file-format or SDK downgrade is needed.

**部署说明：** 只有 `server` 对外开放。重启 `server` 不打断生成；`agent` 离线时仍可登录，聊天返回 503。升级前先用旧 Compose 停服务，保留卷；在 `deploy/.env` 中新增独立的 `BANGENT_AGENT_TOKEN`。回退时停新服务，用旧版本和原卷启动即可。
