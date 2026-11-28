# 0011 — The first visit makes the admin account

Date: 2026-11-29
Status: accepted
Supersedes: the Bootstrap item of 0007

## Context

0007 made the owner account with a one-time setup token: the server logged it, the owner copied it from the log into `/setup`. Reading a container log to open a web page is a step too many for a single-user tool.

## Decision

- While no account exists, every page goes to `/setup`, which asks for an email and a password. `POST /api/auth/setup` with `{ email, password }` makes the account, hands it the rows made before it, and signs it in, in one transaction that checks again that no account exists; of two concurrent setups one gets 201 and the other 409.
- That account is the admin: the owner of 0007, the only account the server serves. Registration is then closed: setup answers 409 and `/setup` redirects to `/login`.
- The setup token is gone: no token is generated or logged, `setup-token.ts` is removed, and migration 0007 drops `setup_tokens`. The start log says `bangent: no account yet; the first visit to /setup creates the admin account and closes registration.` while none exists.
- Setup keeps the same-origin check of every state-changing request, the email and password rules, and argon2id.

## Consequences

- Between the first start and the first setup, anyone who can reach the server can become the admin, and the admin runs commands as the server's user. On a VPS (0005) open `/setup` right after `docker compose up`; to keep it unreachable meanwhile, start without the Traefik route or reach the port through an SSH tunnel.
- Rolling back means reverting this change; an existing account is unaffected either way, since setup only runs with no account.
