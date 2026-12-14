# R23 evidence index

The manual workflow retains `first-native-<run-id>-<attempt>` for seven days. Run data uses synthetic fixture content. The reviewed QA overlay requires two commits above the pinned candidate.

| Artifact | Observations | Acceptance check |
|---|---|---|
| `source.tsv` | QA commit/tree, candidate commit/tree, archive hash, Bun/Pi versions, APK hash and archive comparison | Candidate must be `cc32558eecafdd491cf5e3954798395535896af4` with tree `3f0c62dd3dfbdd391847115e1345c7b8f5814c59`. Compare installed bytes separately. |
| `installed.json` | Emulator serial, API/ABI, KVM precondition, package and host/device APK hashes | Require SDK 35, x86_64, KVM and matching nonempty SHA-256 values. |
| `<lang>-<case>/timeline.jsonl` | Sequenced listener, reverse, Android request, forward, hold, socket close, HTTP acceptance, SSE receipt and wire events | Join session/request IDs and per-connection `xid`. Listener start precedes reverse/journey and listener stop follows completion. |
| `frame-*-connect-address-entered.xml` and `.png` | Connect field after input and before credentials | XML EditText must equal the dynamically observed loopback endpoint. Match reverse-list ports, socket local port, Host and Origin. |
| `<lang>-<case>/frame-*.xml` and `.png` | UIAutomator nodes and actual screenshot at each named checkpoint | Recompute hashes. Derive draft, reply, language and recognizable seed checks from app nodes. CB can retain a screen after leaving MainActivity. |
| `<lang>-<case>/inventory-*.json` | Sanitized SQLite row, API snapshot/list, Pi session-file entries and provider call records | Join database/API session IDs, observed prompt request ID, persisted receipt and model response ID. Cross-check draft hashes and transcript hashes. |
| `verdict.json` | Requested selection, source/device gates, per-case probe failures and product contradictions | Every requested case must have complete positive evidence and satisfy expected behavior. |

`seed-visible` inventory ties the seeded session/title to API list state and the `language-and-seed` UI nodes. `create-held` captures C/CB persistence while the actual response is withheld. `I-request-held` and the final inventory bracket a hold, client EOF and zero prompt forwards. `H-confirmations-held` occurs between both channel holds and both socket closures. Final H/S inventories include matching API and session-file receipts, one provider execution and one user/assistant turn.

The timeline's `persisted`, `seed-visible-reference`, `receivedByServer`, `piReceiptIntercepted`, `httpWire`, `sseWire` and precomputed frame-label claims have no acceptance role. Host negatives supply those success claims while removing or contradicting the underlying observations. Each must fail. Missing evidence receives `probe-failure`; valid contradictory UI nodes receive `product-red`.

The session-file projection retains entry type/ID, parent ID, prompt request ID/disposition and hashed message summaries. The raw session-file digest identifies the sample. Credentials, cookies, authorization headers, raw request bodies, system prompts and tools are excluded. XML capture occurs before login credentials and after sign-in.

## Review-fix host artifacts

`/workspace/out/r23-android-first/review-synthetic-fixtures-final/` preserves a complete accepted twelve-case synthetic selection with hash-checked PNG/XML/JSON files, `synthetic-verdict.json`, a `SYNTHETIC.txt` marker and per-negative inputs/results. Synthetic PNGs contain generated 1×1 pixels. These fixture files exercise the acceptance gate.

`review-host-check.log` records deterministic loopback lifecycle and HTTP/SSE tests plus fifteen gate negatives. `review-verification.md` records commands, failures, results and boundaries. `qa-progress.md` records the starting HEAD and review findings. The prior artifacts and original patch remain available under their existing names.

The local Pi smoke is pending after dependency-install timeouts and a missing `chalk` package during candidate startup. Real KVM, APK hashes and English/Chinese device outcomes require the main Chat's manual run and review of actual device artifacts.
