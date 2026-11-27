# Setup spikes

v0 feature work starts after spikes 1 and 3 pass. Spike 2 belongs to the future isolated executor and does not gate v0 local mode (ADR 0001, amendment: local-first). Each spike reports pass or fail with evidence: the command, the log, and a screenshot where visual.

## 1. UI foundation

TanStack Start + StyleX + Base UI (menu, combobox, dialog) + one UI SDK primitive on one page, rendered with SSR, under Vite 8 with React 19.

Pass: `bun run build` succeeds, the page renders server-side with styles applied, the Base UI menu opens and selects by keyboard and by pointer, the dialog traps focus and restores it on close, the UI SDK primitive handles its own behaviour, no hydration warnings.

Fail action: pin Vite 7, record the error and the version matrix that failed.

## 2. Sandbox + Pi (future isolated executor)

Not a v0 gate. v0 runs Pi as a local process in the project directory and does not need this spike. It applies when an isolated executor (E2B or another) is added behind the Executor interface. The original definition is kept below.

A sandbox created through the E2B SDK (Embed on a KVM host, or E2B Cloud), running `pi --mode rpc` inside it, answering one prompt through a stub model endpoint.

Pass: sandbox create → pi RPC handshake → streamed answer → pause → resume → answer continues; sandbox killed afterwards.

Note: the current dev machine has no `/dev/kvm`, so this runs against E2B Cloud unless we get a KVM host.

## 3. Chat wire

`POST /api/chat` accepts `UIMessage[]`, maps Pi events to UI message parts, and streams them. Reconnecting with `Last-Event-ID` replays from the cursor without duplicating parts.

Pass: an integration test drives the Hono handler with a fake sandbox and a fake model; a second test drops the stream and resumes from a cursor; the resulting parts list is identical to the uninterrupted case.
