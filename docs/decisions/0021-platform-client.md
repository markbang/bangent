# 0021 — A default Pi extension is a client of the platform

Date: 2026-11-30
Status: accepted; amended by 0022 (in Compose, default keys derive from a deployment secret and survive a restart)

**Decision.** Compose `@bangent/pi-extension-bangent` into each hosted Chat as an extension factory, beside discovered Pi extensions. Its single `bangent` tool uses the same HTTP API and `@bangent/sdk` as the browser. This amends ADR 0013's no-added-tools rule without changing Pi's built-in tool definitions. No new session store, scheduler or agent-only routes. A Chat created from another Chat is an ordinary owner session.

The factory captures the project and resolves the current bangent session ID on every invocation: a fork or clone can move a running Pi to another Chat. Never use the Pi session file's UUID as the web ID or write session context into the process environment. `session.start` creates a Chat, applies model and thinking, then sends its first prompt; it returns the target ID even in a post-creation error message. `session.send` returns when Pi accepts a message, not when the answer finishes. Use `session.read` for the reply. Trust and extension dialog decisions stay in the web interface.

A hosted factory receives an owner bearer credential; a standalone factory reads the connection from its environment. `/api` accepts this credential only after the owner account exists. Cookie sessions keep their same-origin and CSRF checks. Shell commands receive their Chat identity and a separate bearer for their own Chat, not the host credential (ADR 0019). Default credentials rotate on process restart; configure a stable `BANGENT_API_KEY` for external clients or commands that outlive a deploy. Rotation invalidates credentials derived from the old key. The sandbox remains shared by the owner's sessions; these tokens do not isolate processes from one another.

**Rollback.** Revert the extension, its host wiring and bearer middleware together. Existing sessions, Pi files, cookie auth and database schema require no migration.

**Usage / 使用说明:** [Platform client](../platform-client.md).
