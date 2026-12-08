# 0012 — Server, protocol and SDK packages

Date: 2026-11-29
Status: accepted; amended by 0022 (Pi and the stores live in `packages/agent`; `packages/server` is the public API in front of it) and 0021 (bearer keys for non-browser clients)

## Context

The API lived in `apps/web/server/`, inside the web app. The boundary lint kept the pages from importing it, so the pages declared every request and answer type a second time. Desktop, mobile, a CLI and a public SDK are planned; each would have been one more copy of the contract, and none could reuse the server without depending on the web app.

## Decision

- **Packages.**
  - `packages/server` (`@bangent/server`): the Hono app, stores, migrations, Pi runtime, executor and workspace, with their tests. `src/index.ts` is what a host needs (`startApiServer`, `createChatApp`, `guardPage`, `clientIpOf`, `publicRequest`, `closeOnSignal`, `isApi`, `AuthService`). `src/serve.ts` runs `/api` alone on loopback, as `bun dev` and a future desktop shell need.
  - `packages/protocol` (`@bangent/protocol`): the contract. Route paths, request and answer types, error codes, cookie and header names, the cursor format, and shared constants (default model, attachment limit, minimum password length). The server's own types are these.
  - `packages/sdk` (`@bangent/sdk`): `createClient({ baseUrl, fetch })`, a typed method for each route, and `ApiError` with the status, the server's code and its message. It re-exports the protocol. Browser concerns (the CSRF header, leaving for sign-in on 401) stay in the caller's `fetch`.
  - `apps/web`: the pages, calling the API only through the SDK, and `server.ts`, which serves the built pages and `@bangent/server` from one process.
- **Direction.** `web → sdk → protocol`, `web/server.ts → server → protocol`. The boundary lint enforces it: client code (`apps/web/src`, `packages/ui`, `packages/sdk`, `packages/protocol`) imports nothing in `packages/server` or `apps/web/server.ts`, and the protocol and SDK import at run time only each other, so any JavaScript runtime can load them.
- **Deployment is unchanged.** One process and one image serve the pages and `/api`; same port, same cookies, no CORS. Each package declares its own dependencies, because the workspace uses Bun's isolated linker: the server owns `hono`, `ai` and Pi.
- **Contract test.** `packages/server/test/sdk.test.ts` drives the real Hono app through the SDK, with no ports.

## Not decided here

- **Non-browser auth.** The API authenticates by cookie with a same-origin check and a CSRF header, which a CLI or mobile client cannot meet. Bearer tokens (how they are issued, shown, scoped and revoked) are decided with the first such client.
- **Versioning.** Clients that ship separately (mobile) lag the server. Whether that means `/api/v1` or additive-only changes is decided with the first such client.

## Consequences

- Paths moved: `apps/web/server/**` → `packages/server/src/**`, `apps/web/dev-api.ts` → `packages/server/src/serve.ts`, server tests `apps/web/test/**` → `packages/server/test/**`. Accepted ADRs and dated spike notes keep the paths of their time.
- `bun dev` still starts the API with `apps/web` as its working directory, so the default database stays at `apps/web/.data/bangent.sqlite`.
- A new route is added to `paths` and its types in the protocol, then to the SDK; the pages and other clients get it from there.
- Rolling back is reverting this change; no data, schema or wire format changed.
