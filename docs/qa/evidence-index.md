# R23 evidence index

The manual workflow retains `first-native-host-<run-id>-<attempt>` and (only after the host gates pass and device job starts) `first-native-<run-id>-<attempt>` for seven days. Run data uses disposable fixture content. Preparation requires one follow-up commit after the reviewed full-run tree above the pinned candidate; the reviewed three-commit QA tree must also match.

| Artifact | Observations | Acceptance check |
|---|---|---|
| `source.tsv` | QA commit/tree, candidate commit/tree, archive hash, Bun/Pi versions, APK hash and archive comparison | Candidate must be `cc32558eecafdd491cf5e3954798395535896af4` with tree `3f0c62dd3dfbdd391847115e1345c7b8f5814c59`. Compare installed bytes separately. |
| `installed.json` | Emulator serial, API/ABI, KVM precondition, package and host/device APK hashes | Require SDK 35, x86_64, KVM and matching nonempty SHA-256 values. |
| `<lang>-<case>/timeline.jsonl` | Sequenced listener, reverse, Android request, forward, hold, socket close, HTTP acceptance, SSE receipt and wire events | Join session/request IDs and per-connection `xid`. Listener start precedes reverse/journey; the post-removal reverse list and any errors precede listener stop. Failure events have sequence and monotonic time like other events. |
| `frame-*-connect-address-entered.xml` and `.png` | Connect field after input and before credentials | XML EditText must equal the dynamically observed loopback endpoint. Match reverse-list ports, socket local port, Host and Origin. |
| `<lang>-<case>/frame-*.xml` and `.png` | UIAutomator nodes and actual screenshot at each named checkpoint | Recompute hashes. Derive draft, reply, language and recognizable seed checks from app nodes. CB can retain a screen after leaving MainActivity. |
| `<lang>-<case>/inventory-*.json` | Sanitized SQLite row, API snapshot/list, Pi session-file entries and provider call records | Join database/API session IDs, observed prompt request ID, persisted receipt and model response ID. `sessionFile` distinguishes unallocated, safely allocated but unwritten, and written. A missing file is allowed only with a running Pi host, no active run, no receipts/turns and an unprompted DB row. `nextCursor: null` proves the API page is complete. Cross-check draft hashes and transcript hashes. |
| `verdict.json` | Host gates or device selection, setup/stage failures, per-case probe failures and product contradictions | Host must pass before device. Every requested device case must have complete positive evidence and satisfy expected behavior. Early failure still produces a stage verdict; full action setup/boot logs are in the corresponding run. |
| `diagnostics/<stage>.json` and separate `.stdout.log` / `.stderr.log` | Command, exit code, elapsed seconds and sanitized output for host-check, install, build, smoke, APK install and each device case | Inspect the leaf phase first. A timeout or failed setup is a probe failure, not product red. A case with no child status means it did not finish capture. |
| `<case>/model.*.log`, `agent.*.log`, `server.*.log` (also in `smoke/`) | Individual subprocess stdout/stderr, saved on startup failure and normal teardown; `process-stopped` in the timeline holds exit status | Read service stderr and the smoke/case traceback together. Raw streams stay in anonymous temporary files; only redacted text is written out. |
| `smoke/inventory-smoke.json` and `smoke/timeline.jsonl` | Real host API result, persisted Pi receipt and observed fake-provider call | Same session and request IDs, one matching provider call, exact fake reply and settled transcript; no device observations. |

`seed-visible` inventory ties the seeded session/title to API list state and the `language-and-seed` UI nodes. `create-held` captures C/CB persistence while the actual response is withheld. `I-request-held` and the final inventory bracket a hold, client EOF and zero prompt forwards. `H-confirmations-held` occurs between both channel holds and both socket closures. Final H/S inventories include matching API and session-file receipts, one provider execution and one user/assistant turn.

The timeline's `persisted`, `seed-visible-reference`, `receivedByServer`, `piReceiptIntercepted`, `httpWire`, `sseWire` and precomputed frame-label claims have no acceptance role. Host negatives supply those success claims while removing or contradicting the underlying observations. Each must fail. Missing evidence receives `probe-failure`; valid contradictory UI nodes receive `product-red`.

The session-file projection retains entry type/ID, parent ID, prompt request ID/disposition and hashed message summaries. The raw session-file digest identifies the sample. Credentials, cookies, authorization headers, raw request bodies, system prompts and tools are excluded. XML capture occurs before login credentials and after sign-in.

## Review-fix host artifacts

`/workspace/out/r23-android-first/review-synthetic-fixtures-final/` preserves a complete accepted twelve-case synthetic selection with hash-checked PNG/XML/JSON files, `synthetic-verdict.json`, a `SYNTHETIC.txt` marker and per-negative inputs/results. Synthetic PNGs contain generated 1×1 pixels. These fixture files exercise the acceptance gate.

`review-host-check.log` records deterministic loopback lifecycle and HTTP/SSE tests plus fifteen gate negatives. `review-verification.md` records commands, failures, results and boundaries. `qa-progress.md` records the starting HEAD and review findings. The prior artifacts and original patch remain available under their existing names.

`/workspace/out/r23-android-first/host-gates-baseline/` records the later successful fresh candidate install and real host smoke before the final QA changes. `host-gates-final/` holds the final overlay's fresh-candidate proof, host-check, redaction and failure regressions, syntax checks and official Gradle pin evidence. Earlier incomplete install and startup failures remain at their original paths. See `/workspace/out/r23-android-first/qa-progress.md` for final command statuses and artifact locations.

Original device run 49208978470 remains the record of the historical verdicts. Rechecking its immutable artifacts against a newer gate cannot establish observations never captured, including the post-removal reverse list. A follow-up device run must be separate from host verification.
