# 0024 — Bun APIs, not Node builtins

Date: 2026-11-30
Status: accepted

## Context

The product runs on Bun alone (ADR 0001). Runtime code still imported `node:crypto`, `node:util`, `node:zlib`, `node:timers/promises` and `node:net` for work Bun does itself. Each of those imports says the Node fallback is a supported path and hides which API actually runs, so a Bun-only assumption (`Bun.env`, `Bun.sleep`, `crypto.getRandomValues`) looked optional.

## Decision

Runtime code uses the Bun API wherever Bun has one:

| Was | Now |
| --- | --- |
| `createHash` / `createHmac` / `timingSafeEqual` | `new Bun.CryptoHasher(...)`, and `constantTimeEqual` over two digest `Uint8Array`s |
| `randomBytes(32).toString('base64url')` | `crypto.getRandomValues(new Uint8Array(32)).toBase64({ alphabet: 'base64url', omitPadding: true })` |
| `homedir()` / `tmpdir()` | `Bun.env.HOME` / `Bun.env.TMPDIR` are the same variables without the fallbacks (nobody's home for a bare service, the first of `TMPDIR`, `TMP`, `TEMP`, then `/tmp`), so `node:os` stays |
| `format(error)` / `inspect` | `Bun.inspect(error)` |
| `brotliCompressSync` / `gzipSync` | `CompressionStream('brotli' \| 'gzip', { level })` behind one `compress()` |
| `isIP` (proxy client IP) | `isAddress()` in `packages/server/src/forwarded.ts` |
| `setTimeout` promise wrappers, `delay()` | `Bun.sleep` |
| `spawn` + negative-pid group kill (`scripts/dev.ts`) | `Bun.spawn({ detached: true })` + `process.kill(-pid)`, `SIGKILL` after 5 s |

`node:path`, `node:fs` and `node:os` stay. Bun implements them inside the binary and ships no Bun API for the parts the project uses: `Bun.path`, `Bun.join`, `Bun.dirname`, `Bun.readdir`, `Bun.homedir`, `Bun.tmpdir` do not exist, and `Bun.file` has no directory listing, no `realpath`, and no mode-0600 atomic write (`openSync` → `writeSync` → `fsyncSync` → `renameSync` in `packages/agent/src/pi/agent-dir.ts`). `node:os` is here for `homedir()` and `tmpdir()` alone, which read the passwd database and a list of environment variables when the obvious one is unset; no Node process runs. The guard below keeps anything else out.

`constantTimeEqual` lives in `packages/protocol/src/auth.ts` so the server, the sandbox and `packages/internal` compare secrets the same way; `packages/sandbox` depends on the protocol for it, which its image already carries (`deploy/Dockerfile` copies `packages/protocol/src`).

`scripts/check-server-boundary.ts` (run by `bun run test` and via `apps/web/test/server-boundary.test.ts` in `bun test`) fails a runtime file that imports a `node:` specifier outside that allowlist and names the Bun API to use instead. Tests, scripts, and `scripts/pi-rpc-capture.ts` — which drives the real `node` binary to capture Pi's RPC fixtures — are outside the guard.

## Measured

2026-11-30, Bun 1.4.5:

- `new Bun.CryptoHasher('sha256').update(x).digest('base64url')` equals `createHash`; `new Bun.CryptoHasher('sha256', key)` equals `createHmac`; `Uint8Array#toBase64` equals `Buffer#toString('base64url')`.
- `bun start` on the built client: a 368,932-byte asset is served as 111,230 bytes with `content-encoding: br` and 119,533 with `gzip`, and both inflate to the plain asset byte for byte.
- `bun test`: 197 pass, including the boundary guard; `bun scripts/smoke-isolation.ts` passes, which exercises the service credential, the sandbox bearer and SSE replay across an API restart.
- `bun dev` starts agent, API and Vite, Ctrl-C stops all three with no leftover process group, and an API crash stops the other two.

## Consequences

- One runtime: a Bun API is used where a Bun API exists, and the four `node:` specifiers that remain (`fs`, `fs/promises`, `os`, `path`) are named in one allowlist rather than scattered across imports.
- The replacements are drop-in: no wire format, database or file layout changed.
- Rolling back is reverting the files; nothing was migrated.
