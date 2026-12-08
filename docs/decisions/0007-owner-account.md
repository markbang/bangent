# 0007 — One owner account

Date: 2026-11-28
Status: accepted; amended by 0008 (settings), 0011 (bootstrap) and 0013 (per-session workspaces became projects)

## Context

The server ran commands and held provider credentials for anyone who could reach it (0005, 0006). It needs one account, the owner's, with no registration, and its data must already be keyed by account so more users never need a migration.

## Decision

- **Bootstrap.** (Superseded by 0011: the first visit to `/setup` makes the account, with no token.) With no user, each start writes a fresh random token's SHA-256 to `setup_tokens` and logs `bangent setup token: <token>`; `bun apps/web/server/auth/setup-token.ts` does the same inside the container. `POST /api/auth/setup` with the token, an email and a password creates the account, deletes the token and signs in, in one transaction. Then registration is closed: setup answers 409 and the command refuses. There is no default account.
- **Passwords.** `Bun.password.hash` with argon2id. Login verifies against a dummy argon2id hash when the email is unknown, and answers the same 401 for both cases.
- **Sessions.** `auth_sessions` keeps the SHA-256 of a random 32-byte id, the owner, a CSRF token, `created_at` and `last_seen_at`. Idle 7 days, absolute 30 days (`BANGENT_SESSION_IDLE_MS`, `BANGENT_SESSION_ABSOLUTE_MS`; `AuthService` takes a clock for tests). Login and setup always issue a new id and delete the one presented; logout deletes it. Cookie `bangent_session`: HttpOnly, Secure, SameSite=Lax, Path=/.
- **CSRF.** Every POST, PUT, PATCH and DELETE must carry an `Origin` (else `Referer`) equal to the request's public origin. Outside login and setup it must also carry `x-csrf-token` equal to the `bangent_csrf` cookie and to the session's token. Login, setup and `PUT /api/settings` refuse any query string.
- **Limiter.** `login_failures` rows by `account:<normalized email>` and `ip:<client>`: 5 per account and 20 per IP in 15 minutes, then a generic 429; success clears both. The client IP is the socket peer, or the last `X-Forwarded-For` entry when the peer is a loopback or private address (Traefik on the compose network).
- **Routes.** Public: `GET /api/health` (`{ ok }`), `GET /api/auth/state` (`{ setupRequired }`), `POST /api/auth/login`, `POST /api/auth/setup`. Everything else under `/api` needs the owner's session (401 JSON, before any SSE starts; a session of any other user is 403). Pages are decided in `server.ts` before TanStack Start renders: `/setup` while no account exists, `/login?next=<path>` without a session, `/` for a signed-in visit to either. Static assets stay public. Under Vite, the root route renders nothing until `/api/auth/me` answers 200.
- **Ownership.** `sessions`, `runs` and `attachments` have an indexed `user_id`; `user_settings` and `auth_sessions` reference `users`. Every session query is scoped to the account (`SessionStore.forOwner`), runs are checked with `RunStore.ownedBy`, attachments copy their session's owner. Rows made before setup have `user_id` NULL and are assigned to the owner inside the setup transaction.
- **Workspaces.** A new session's workspace is `<workspace root>/<user id>/<session id>`. A workspace made before accounts stays at `<workspace root>/<session id>`, because its checkpoints are bound to that root.
- **Settings.** (Superseded by 0008: Pi's files in `<data dir>/agent` hold the model and keys; a saved row moves there once.) Per account in `user_settings`. Before setup the legacy `<data dir>/settings.json` still configures the server; setup copies it, credentials included, into the owner's row and deletes the file. The SQLite file and its WAL are made 0600 on open. The API shapes of 0006 are unchanged.

## Consequences

- The health probe no longer prints the provider verdict; it gets `{ ok }` from the same rule, and the startup log and `/settings` carry the detail.
- Only the first user is served. A second user needs an ADR for who owns the provider and its credential; the schema already carries `user_id`.
- Credentials are now in the SQLite file instead of `settings.json`; back up `/data` with the same care.
- `X-Forwarded-For` is trusted from private peers. The compose file publishes the port on `127.0.0.1` only, so the private peer is Traefik; exposing the port elsewhere would let a client on that network choose its counted IP (the per-account limit still applies).
