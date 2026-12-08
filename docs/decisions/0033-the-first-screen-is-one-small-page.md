# 0033 — The first screen is one small page, read while the page signs in

Date: 2026-12-08
Status: accepted
Extends: 0032 (the transcript is one window)

## Context

Once the transcript read ahead by itself (0032), the first page no longer had to hold everything a reader might want above them. It still held 300 KB. On a session of 120 turns, that was 226 rows, drawn before the reader saw anything. A full page load also read the snapshot only after the page had confirmed the owner (`/api/auth/me`) and drawn the chat shell, one after the other.

## Decision

- **A snapshot carries 32 KB of its newest messages; a page read with a cursor carries 64 KB.** Bytes stand in for height: 32 KB of prose is several screens. A page always holds at least one message, so one large message is still a page of its own. The window reads the rest as the reader nears it, and each read draws about 45 rows, not 226.
- **A forward page includes the message that crosses its budget.** Otherwise a restored position just before a long message would get a few short rows below it, too short to scroll to.
- **Nothing reads ahead until the visit has looked for its saved position.** A short first page is near its top edge at once, and a read there would race a restore that is about to show another window.
- **A full page load reads the snapshot while it checks who is signed in.** It uses a client that does not leave for sign-in on a 401, since the same address serves a guest the shared page. The session sync uses that read once, if it succeeded; otherwise it reads the snapshot itself. A page reached by navigating inside the app already knows its owner and reads as before.

## Measured

2026-12-08, Chromium, production build, the fake provider. A session of 120 turns (markdown with code, every fourth a tool run), opened 8 times per variant in fresh contexts. Before and after builds were alternated twice, on a shared 4-core machine; the table gives medians.

| | before | after |
| --- | --- | --- |
| First message on screen, no throttling | 772 ms | 498 ms |
| First message on screen, 4× CPU slowdown | 2990 ms | 1825 ms |
| Main thread blocked before it (long tasks over 50 ms), 4× | 1420 ms | 673 ms |
| Snapshot | 307 KB, 226 rows | 39 KB, 24 rows |
| Snapshot request starts, 4× | 1290 ms | 850 ms |

With 4× CPU, the 850 ms before the request is the boot itself: about 1.2 MB of script evaluated and the shell drawn. That is the next cost, not the transcript's.

## Consequences

- A reader who scrolls up reads more, smaller requests: each takes about 20 ms on the server, and the window starts them a screen and a half early.
- `trace=summary` pages keep their 64-message cap; their byte cap follows the page budget.
- Rolling back is two constants and the early read.
