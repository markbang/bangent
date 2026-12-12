#!/usr/bin/env python3
"""Single old-to-new test-certificate-only rehearsal on a disposable API 35 emulator."""
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import runpy
import signal
import subprocess
from urllib.request import Request
import sys
from xml.etree import ElementTree as ET

SCRIPTS = Path(__file__).resolve().parent
reading = runpy.run_path(str(SCRIPTS / "reading-qa.py"))
ReadingQa, Frame, adb, require, until, APP, PILL = (
    reading[name] for name in ("ReadingQa", "Frame", "adb", "require", "until", "APP", "PILL")
)
DRAFT = "Upgrade QA unsent draft"
DRAFT_SHA = sha256(DRAFT.encode()).hexdigest()
EMPTY_SHA = sha256(b"").hexdigest()
REPLY_PREFIX = "Synthetic upgrade reply "
PROMPT_REJECTIONS = frozenset({"unauthorized", "csrf", "upgrade-not-sealed", "wrong-upgrade-thread",
                               "duplicate-upgrade-prompt", "upgrade-draft-changed", "unexpected-upgrade-prompt", "not-found"})
PNG_HEADER = b"\x89PNG\r\n\x1a\n"
SETTING_LABELS = (("System", "Light", "Dark"), ("System", "English", "简体中文"))
STARTUP = runpy.run_path(str(SCRIPTS / "test-cert-startup.py"))
INSTALLER = runpy.run_path(str(SCRIPTS / "test-cert-install.py"))
SETTINGS_MARKERS = ("Appearance", "Language", "Sign out", "外观", "语言", "退出登录")
PALETTES = {"light": (255, 240), "dark": (25, 34)}  # Selected thumb and unselected track.


def settings_rows(frame):
    if not all(frame.labeled(label) for label in SETTINGS_MARKERS[:3]):
        return None

    def points(label):
        centers = set()
        for node in frame.nodes:
            if label in (node["text"], node["content-desc"]):
                x1, y1, x2, y2 = Frame.bounds(node)
                if x2 > x1 and y2 > y1:
                    centers.add(((x1 + x2) // 2, (y1 + y2) // 2))
        return centers

    rows = []
    for system, middle, right in SETTING_LABELS:
        # System occurs twice. Match it to its own evenly spaced three-option row.
        candidates = [(a, b, c) for a in points(system) for b in points(middle) for c in points(right)
                      if max(a[1], b[1], c[1]) - min(a[1], b[1], c[1]) <= 8
                      and b[0] - a[0] >= 60 and abs((b[0] - a[0]) - (c[0] - b[0])) <= 8]
        if len(candidates) != 1:
            return None
        rows.append(candidates[0])
    return rows if rows[0][0][1] < rows[1][0][1] else None


def rendered_settings(png, rows):
    image = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-f", "png_pipe", "-i", "pipe:0",
         "-frames:v", "1", "-c:v", "ppm", "-f", "image2pipe", "pipe:1"],
        input=png, capture_output=True, timeout=10,
    )
    require(image.returncode == 0, "ffmpeg could not decode the device Settings PNG")
    magic, size, depth, rgb = image.stdout.split(b"\n", 3)
    width, height = map(int, size.split())
    require(magic == b"P6" and depth == b"255" and len(rgb) == width * height * 3, "Invalid Settings RGB frame")

    matches = []
    for row in rows:
        offset = (row[1][0] - row[0][0]) // 3
        # Sample inside each slot but to either side of its centered label and away from borders.
        colors = []
        for x, y in row:
            points = [(x + dx, y + dy) for dx in (-offset, offset) for dy in (-5, 0, 5)]
            if not all(0 <= px < width and 0 <= py < height for px, py in points):
                return None
            colors.append({rgb[3 * (py * width + px):3 * (py * width + px) + 3] for px, py in points})
        if any(len(samples) != 1 for samples in colors):
            return None
        colors = [samples.pop() for samples in colors]
        for palette, (thumb, track) in PALETTES.items():
            thumb, track = bytes([thumb]) * 3, bytes([track]) * 3
            if colors.count(thumb) == 1 and colors.count(track) == 2:
                matches.append((palette, colors.index(thumb)))
    if len(matches) == 2 and matches[0][0] == matches[1][0]:
        return matches[0][0], matches[0][1], matches[1][1]


def send_control(frame):
    def labels(node):
        return node.get("text", ""), node.get("content-desc", "")

    def rect(node):
        bounds = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node.get("bounds", ""))
        if bounds:
            x1, y1, x2, y2 = map(int, bounds.groups())
            if x1 < x2 and y1 < y2:
                return x1, y1, x2, y2

    def contains(outer, inner, strict=False):
        edge = int(strict)
        return (outer[0] + edge <= inner[0] and outer[1] + edge <= inner[1] and
                inner[2] <= outer[2] - edge and inner[3] <= outer[3] - edge)

    nodes = list(frame.root.iter("node"))
    matches = [node for node in nodes if node.get("package") == APP and "Send" in labels(node)]
    if len(matches) != 1:
        return None, "send-label-count"
    label = matches[0]
    parents = {child: parent for parent in frame.root.iter() for child in parent}
    # API 35 Compose exports the label as a child of the button's click owner. Never climb past that owner.
    owner = label if label.get("clickable") == "true" else parents.get(label)
    if owner is None or owner.get("clickable") != "true":
        return None, "no-click-owner"
    composer = parents.get(owner)
    windows = frame.root.findall("node")
    fields = [node for node in nodes if node.get("package") == APP and node.get("class") == "android.widget.EditText"]
    if (len(windows) != 1 or composer is None or composer.get("clickable") != "false" or
            len(fields) != 1 or parents.get(fields[0]) is not composer):
        return None, "wrong-composer"
    field = fields[0]
    ancestors = []
    node = composer
    while node is not frame.root:
        ancestors.append(node)
        node = parents[node]
    if any(node.get("package") != APP for node in (label, owner, *ancestors)):
        return None, "wrong-composer"
    if any(node.get("enabled") != "true" for node in (label, owner, field, *ancestors)):
        return None, "disabled-control"
    owned = set(owner.iter("node"))
    if (set(labels(label)) - {"", "Send"} or owner.get("scrollable") == "true" or
            any(node.get("package") != APP or any(labels(node)) or
                (node is not owner and node.get("clickable") != "false") for node in owned - {label})):
        return None, "ambiguous-owner"
    label_rect, hit, group, edit = map(rect, (label, owner, composer, field))
    if not (label_rect and hit and group and edit and contains(hit, label_rect) and contains(group, label_rect)):
        return None, "invalid-bounds"
    # On the QA Pixel 6, Compose expands a 44 dp field to 48 dp (5 px above the composer
    # when the field is first). Allow that edge only; keep the real bounds for all other checks.
    if edit[3] <= group[1] or not contains((group[0], group[1] - 5, *group[2:]), edit):
        return None, "invalid-bounds"
    x, y = (hit[0] + hit[2]) // 2, (hit[1] + hit[3]) // 2
    if ((x, y) != ((label_rect[0] + label_rect[2]) // 2, (label_rect[1] + label_rect[3]) // 2) or y < edit[3]):
        return None, "invalid-bounds"
    # Expanded touch bounds still have to fit all outer ancestors and the window.
    if (len(ancestors) < 2 or ancestors[-1] is not windows[0] or
            any((bounds := rect(node)) is None or not contains(bounds, hit, strict=node is windows[0]) or
                (edit[1] < group[1] and not contains(bounds, edit, strict=node is windows[0]))
                for node in ancestors[1:])):
        return None, "invalid-bounds"
    for node in composer.iter("node"):
        if node not in owned and node.get("clickable") == "true" and (bounds := rect(node)):
            if bounds[0] <= x < bounds[2] and bounds[1] <= y < bounds[3]:
                return None, "ambiguous-owner"
    return owner.attrib, "ready"


class UpgradeQa(ReadingQa):
    def __init__(self, out, control):
        super().__init__(out)
        self.control = control
        self.stage = "fixture-ready"
        self.failure_pixels = None
        self.installation = None
        self.cold = None
        self.last_ui = None
        self.last_prompt = None

    def note(self, stage, **proof):
        emit(self.out, stage, **proof)

    def frame(self, quiet=True):
        frame = super().frame(quiet=True)
        if frame is not None:
            self.last_ui = {"at": self.stage, "appNodes": len(frame.nodes), "chats": bool(frame.labeled("Chats")),
                            "thread": bool(frame.labeled(reading["ALPHA"])), "offTail": bool(frame.labeled(PILL)),
                            "draftVisible": self.has_draft(frame), "sendLabel": bool(frame.labeled("Send")),
                            "replyNodes": sum(n["text"].startswith(REPLY_PREFIX) for n in frame.nodes)}
        return frame

    def upgrade_state(self, arm=False):
        request = Request(f"{self.origin}/qa/upgrade", method="POST" if arm else "GET",
                          headers={"X-Upgrade-QA-Control": self.control})
        with reading["LOOPBACK"].open(request, timeout=5) as response:
            state = json.load(response)
        self.last_prompt = {"at": self.stage, "promptAttempts": state["promptAttempts"],
                            "acceptedPrompt": state["accepted"] is not None, "addedRows": len(state["transcript"]["added"]),
                            "draftCleared": state["draftSha256"] == EMPTY_SHA, "blockedWrites": state["blockedWrites"]}
        return state

    def settings(self, initialize=False):
        def wait_for(expected, palette=None):
            def read():
                frame = self.frame()
                rows = settings_rows(frame) if frame is not None else None
                if rows is None:
                    return None
                png = adb("exec-out", "screencap", "-p", binary=True)
                if not png.startswith(PNG_HEADER):
                    return None
                observed = rendered_settings(png, rows)
                if observed and observed[1:] == expected and (palette is None or palette == observed[0]):
                    return rows
                return None
            return until(step, read)

        def tap_option(point):
            adb("shell", "input", "tap", *map(str, point))

        self.click("Settings")
        if initialize:
            step = "system-theme-and-language"
            rows = wait_for((0, 0))
            step = "select-dark-with-language-still-system"
            tap_option(rows[0][2])
            rows = wait_for((2, 0), "dark")
            step = "select-explicit-english"
            tap_option(rows[1][1])
        step = "read-persisted-dark-and-english"
        wait_for((2, 1), "dark")
        self.click("Chats")

    @staticmethod
    def has_draft(frame):
        return any(node["text"] == DRAFT for node in frame.fields())

    def enter_draft(self):
        self.tap(self.tail(95).labeled(reading["COMPOSER"]))
        self.type_text(DRAFT.replace(" ", "%s"))
        self.ui("typed unsent draft", self.has_draft)
        self.back()  # Dismiss the IME, not the thread.
        self.ui("unsent draft after hiding IME", self.has_draft)
        until("old app's draft acknowledged by fixture", lambda: self.draft_state() or None)

    def check_retained(self, state, phase="retaining"):
        check(state["promptAttempts"] == 0 and state["accepted"] is None and state["rejection"] is None,
              "premature-prompt-post")
        check(state["phase"] == phase and state["blockedWrites"] == 0, "fixture-mutation-before-send")
        check(state["transcript"] == self.original["transcript"] and
              (state["host"], state["revision"]) == (self.original["host"], self.original["revision"]), "retained-history-changed")

    def draft_state(self):
        state = self.upgrade_state()
        self.check_retained(state)
        return state if state["draftSha256"] == DRAFT_SHA and state["draftWrites"] > 0 else None

    def position(self, frame):
        title = frame.labeled(reading["ALPHA"])
        if not (title and frame.labeled(PILL) and self.has_draft(frame)):
            return {}
        toolbar_top = Frame.bounds(title)[1]
        result = {}
        # Use several visible saved messages so restoring only the tail cannot pass.
        for n in range(73, 93):
            if (row := frame.row(n)) and (y := Frame.bounds(row)[1] - toolbar_top) > 0:
                result[n] = y
        return result

    def anchor(self, stage, expected=None, tolerance=0):
        def position_matches(frame):
            measured = self.position(frame)
            if expected is None:
                return len(measured) >= 2
            return sum(abs(measured[n] - y) <= tolerance for n, y in expected.items() if n in measured) >= 2
        frame = self.ui("stable off-tail saved messages and the exact unsent draft", position_matches)
        position = self.position(frame)
        draft = self.draft_state()
        require(draft, "The fixture no longer has the old app's draft")
        self.note(stage, visibleRowsRelativeToToolbarPx=position, priorRows=expected, allowedShiftPx=tolerance,
                  **{k: draft[k] for k in ("draftSha256", "draftWrites", "syncedDraftReads", "promptAttempts")})
        return position

    def cold_open(self, name, before, draft_reads):
        self.open_cold_observed(name)
        self.stage = f"{name}-settings"
        self.settings()
        self.note(self.stage, appearance="Dark", language="English", proof="rendered-thumbs")
        self.stage = f"{name}-auth"
        self.open_alpha()
        after = until("same stored login and a new saved-thread snapshot", lambda: self.reopened(before))
        draft = self.draft_state()
        require(draft and draft["syncedDraftReads"] > draft_reads,
                "Reopened original thread did not read back the acknowledged synchronized draft")
        self.note(self.stage, login=after["auth"]["login"], me=after["auth"]["me"],
                  threadSnapshots=after["snapshots"]["thread"], sameHostAndRevision=True,
                  meBefore=before["auth"]["me"], threadSnapshotsBefore=before["snapshots"]["thread"],
                  syncedDraftReadsBefore=draft_reads, syncedDraftReads=draft["syncedDraftReads"])

    def reopened(self, before):
        state = self.http()
        require((state["host"], state["revision"]) == (before["host"], before["revision"]), "History identity changed")
        require(state["auth"]["login"] == before["auth"]["login"] == 1, "Unexpected re-login or missing original login")
        if (state["auth"]["me"] > before["auth"]["me"] and state["snapshots"]["thread"] > before["snapshots"]["thread"]):
            return state
        return None

    @staticmethod
    def reply_visible(frame, reply):
        toolbar, composer = frame.labeled("Back"), frame.labeled(reading["COMPOSER"])
        replies = [node for node in frame.nodes if node["text"] == reply]
        if not (toolbar and composer and frame.labeled(reading["ALPHA"]) and not frame.labeled(PILL)
                and len(replies) == 1):
            return False
        x1, y1, x2, y2 = Frame.bounds(replies[0])
        return x2 > x1 and Frame.bounds(toolbar)[3] <= y1 < y2 <= Frame.bounds(composer)[1]

    def check_reply(self, sealed):
        state = self.upgrade_state()
        if (reason := state["rejection"]) in PROMPT_REJECTIONS:
            raise ProbeFailure(reason)
        require(state["blockedWrites"] == 0, "Fixture observed an unexpected synthetic mutation")
        require(state["promptAttempts"] <= 1, "Fixture observed more than one prompt POST")
        require(state["rejection"] is None, "Synthetic fixture rejected the candidate prompt")
        accepted = state["accepted"]
        if accepted is None:
            require(state["transcript"] == sealed["transcript"], "Transcript changed without an accepted prompt")
            return None
        request_hash = accepted["requestIdSha256"]
        require(re.fullmatch(r"[0-9a-f]{64}", request_hash) and accepted == {
            "session": "thread", "sessionCookie": True, "csrfCookieAndHeader": True,
            "textSha256": DRAFT_SHA, "requestIdSha256": request_hash, "attachmentCount": 0, "behavior": None,
        }, "The accepted prompt does not match the authenticated plain-text draft and original thread")
        reply = REPLY_PREFIX + request_hash[:12]
        expected = sealed["transcript"]
        require(state["phase"] == "replied" and state["promptAttempts"] == 1 and state["transcript"] == {
            **expected, "threadRows": expected["threadRows"] + 2, "added": [
                {"role": "user", "textSha256": DRAFT_SHA},
                {"role": "assistant", "textSha256": sha256(reply.encode()).hexdigest()},
            ],
        } and (state["host"], state["revision"]) == (sealed["host"], sealed["revision"]),
                "Fixture did not append exactly one user and assistant turn to the unchanged original transcript")
        # Let the app finish handling the successful submission before the final evidence sample.
        if state["draftSha256"] == EMPTY_SHA and state["draftWrites"] > sealed["draftWrites"]:
            return reply, state
        require(state["draftSha256"] == DRAFT_SHA, "An unexpected draft replaced the sent text")
        return None

    def login_from(self, first):
        # Same UI input sequence as ReadingQa.login, consuming the observed Connect frame.
        self.tap(first.fields()[0])
        self.type_text(self.origin)
        self.back()
        self.click("Connect")
        login = self.ui("Login with two fields", lambda f: f.labeled("Welcome back") and len(f.fields()) == 2)
        self.tap(login.fields()[0])
        self.type_text("reading-fixture@example.test")
        self.tap(self.ui("both login fields", lambda f: len(f.fields()) == 2).fields()[1])
        self.type_text("round-nine-fixture-only")
        self.back()
        self.click("Sign in")

    def open_cold_observed(self, name):
        self.stage = f"{name}-launch"
        before = STARTUP["process_state"]()
        self.cold = {"processBefore": before, "launch": None, "end": None}
        check(before == "absent", "not-a-cold-process")
        launch = STARTUP["launch_state"](adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity", timeout=30))
        self.cold["launch"] = launch
        check(launch == COLD, "cold-launch-not-confirmed")
        self.ui("stored account chat list", lambda f: f.labeled("Chats") and f.labeled(reading["ALPHA"]))
        front = STARTUP["foreground"]()
        self.cold["end"] = front
        check(front == FRONT, "foreground-not-confirmed")
        self.note(self.stage, processBefore=before, launch=launch, end=front)
        self.cold = None

    def fresh_observed(self):
        self.stage = "fresh-launch"

        def observed(_, **proof):
            if proof["reason"] != "connect-confirmed":
                self.failure_pixels = proof["pixels"]
            self.note(self.stage, **proof)
            check(proof["reason"] == "connect-confirmed", proof["reason"])

        return STARTUP["observe"](self, self.out, "fresh-install", observed)

    def continued(self, sealed, retained_position, before):
        self.stage = "send-armed"
        until("candidate subscribed to the original thread", lambda: self.http()["threadStreams"] or None)
        armed = self.upgrade_state(arm=True)
        self.check_retained(armed, phase="armed")
        check(armed["draftSha256"] == DRAFT_SHA, "draft-changed")
        self.note(self.stage, promptAttempts=0)
        self.stage = "send-tapped"
        last_reason = "no-frame"

        def target_in(f):
            position = self.position(f)
            if sum(abs(position.get(n, -10000) - y) <= 48 for n, y in retained_position.items()) < 2:
                return None, "anchor-or-draft"
            if any(REPLY_PREFIX in node[key] for node in f.nodes for key in ("text", "content-desc")):
                return None, "reply-before-send"
            return send_control(f)

        def send_ready():
            nonlocal last_reason
            f = self.frame()
            target, last_reason = target_in(f) if f is not None else (None, "no-frame")
            return target

        try:
            until("verified Send in original off-tail thread", send_ready)
        except RuntimeError as exc:
            if str(exc) == "Timed out: verified Send in original off-tail thread":
                raise ProbeFailure(last_reason) from None
            raise
        check(STARTUP["foreground"]() == FRONT, "foreground-not-confirmed")
        frame = self.frame()
        target, reason = target_in(frame) if frame is not None else (None, "no-frame")
        check(target, reason)
        state = self.upgrade_state()
        self.check_retained(state, phase="armed")
        check(state["draftSha256"] == DRAFT_SHA, "draft-changed")
        # The only Send input. If ADB times out after queuing the tap, never issue it again.
        self.tap(target)
        self.note(self.stage, control="Send", session="thread", tapBoundsPx=Frame.bounds(target))

        self.stage = "prompt-confirmed"
        reply, _ = until("one authenticated Send and cleared draft", lambda: self.check_reply(sealed))
        self.note(self.stage, promptAttempts=1, draftCleared=True)
        self.stage = "reply-visible"
        view = self.ui("unique new assistant reply without a new scroll", lambda f: self.reply_visible(f, reply))
        evidence = reply_region(view, reply)
        check(evidence, "unsafe-reply-region")
        check(STARTUP["foreground"]() == FRONT, "foreground-not-confirmed")
        raw = adb("exec-out", "screencap", "-p", binary=True)
        after_frame = self.frame()
        check(after_frame and reply_region(after_frame, reply) == evidence, "reply-frame-changed")
        check(STARTUP["foreground"]() == FRONT, "foreground-not-confirmed")
        bounds, window, viewport = evidence
        png = reply_pixels(raw, bounds, window)
        final = self.check_reply(sealed)
        check(final and final[0] == reply, "final-reply-changed")
        _, state = final
        after = self.http()
        check(after["auth"]["login"] == before["auth"]["login"] == 1 and
              after["snapshots"]["short"] == before["snapshots"]["short"] == 0, "account-or-thread-changed")
        check(len(after["delivered"]) == 2 and all(event["type"] == "message_end" and event["listeners"] > 0
                                                   for event in after["delivered"]), "sse-turn-not-confirmed")
        (self.out / "reply.png").write_bytes(png)
        self.note(self.stage, reply=reply, replyBoundsPx=bounds, windowBoundsPx=window, viewportYBoundsPx=viewport,
                  replyPngSha256=sha256(png).hexdigest(), promptAttempts=1, accepted=state["accepted"],
                  transcript=state["transcript"], draftCleared=True, login=1, shortSnapshots=0, sseRows=2)

    def install(self, package, prior=None):
        apk, row = package
        _, _, version, code, size, host_hash, _ = row
        check(apk.is_file() and not apk.is_symlink() and str(apk.stat().st_size) == size and
              sha256(apk.read_bytes()).hexdigest() == host_hash, "host-apk-mismatch")
        obs, reason = INSTALLER["observe"](apk, row, prior)
        self.installation = obs
        check(reason is None, reason)
        self.note(self.stage, installMode="replace" if prior else "fresh", package=APP, versionName=version,
                  versionCode=int(code), bytes=int(size), hostSha256=host_hash, deviceSha256=obs["sha256"],
                  uid=obs["uid"], firstInstallTime=obs["firstInstallTime"], installation=obs)
        self.installation = None
        return obs

    def replace(self, old, new):
        self.stage = "fixture-ready"
        self.original = self.upgrade_state()
        check(STARTUP["pristine_fixture"]((self.original, self.http())), "fixture-not-pristine")
        self.note(self.stage, threadRows=96, loopbackReverse=True, promptAttempts=0)
        self.stage = "old-installed"
        check(INSTALLER["read"]("am", "get-current-user") == b"0", "unexpected-emulator")
        listed = INSTALLER["package_list"]()
        check(listed != "query-error", "preinstall-query-error")
        check(listed == "absent", "prior-install-present")
        first = self.install(old)
        frame = self.fresh_observed()
        check(STARTUP["pristine_fixture"]((self.upgrade_state(), self.http())), "fixture-not-pristine-after-launch")
        self.stage = "old-login"
        self.login_from(frame)
        self.ui("original test account chat list", lambda f: f.labeled("Chats") and f.labeled(reading["ALPHA"]))
        check(self.http()["auth"]["login"] == 1, "account-or-thread-changed")
        self.note(self.stage, login=1)
        self.stage = "old-settings"
        self.settings(initialize=True)
        self.note(self.stage, appearance="Dark", language="English", proof="rendered-thumbs")
        self.stage = "old-position"
        self.open_alpha()
        self.enter_draft()
        f = self.tail(95)
        x1, _, x2, top = Frame.bounds(f.labeled("Back"))
        _, end, _, _ = Frame.bounds(next(n for n in f.fields() if n["text"] == DRAFT))
        check(end - top > 300, "ime-obstructs-old-position")
        x = str((x1 + x2) // 2)
        adb("shell", "input", "swipe", x, str(top + (end - top) // 5), x, str(top + (end - top) * 3 // 5), "600")
        initial = self.anchor(self.stage)
        before = self.http()
        draft_reads = self.draft_state()["syncedDraftReads"]
        self.stage = "old-cold-launch"
        adb("shell", "am", "force-stop", APP)
        until("old app stopped", lambda: True if STARTUP["process_state"]() == "absent" else None)
        self.cold_open("old-cold", before, draft_reads)
        self.stage = "old-cold-position"
        baseline = self.anchor(self.stage, initial, tolerance=12)
        before = self.http()
        draft_reads = self.draft_state()["syncedDraftReads"]

        self.stage = "new-installed"
        self.install(new, first)
        self.cold_open("new-cold", before, draft_reads)
        self.stage = "new-position"
        retained_position = self.anchor(self.stage, baseline, tolerance=48)
        self.stage = "retention-sealed"
        sealed = self.draft_state()
        check(sealed and sealed["syncedDraftReads"] > draft_reads, "draft-not-synced")
        check(STARTUP["foreground"]() == FRONT, "foreground-not-confirmed")
        self.note(self.stage, promptAttempts=0, blockedWrites=0, draftSha256=DRAFT_SHA,
                  draftWrites=sealed["draftWrites"], syncedDraftReads=sealed["syncedDraftReads"],
                  transcript=sealed["transcript"])
        self.continued(sealed, retained_position, before)


class ProbeFailure(Exception):
    pass


def check(test, reason):
    if not test:
        raise ProbeFailure(reason)


COLD = {"amStatus": "ok", "launchState": "cold", "reportedActivity": "main-activity"}
FRONT = {"resumedActivity": "main-activity", "focusedWindow": "main-activity", "process": "live"}
COMMIT_PINS = {
    "old": ("aab4ba8b1dd5cd0ae522639b302bff62a42e8566", "88e0821e3c99861138d406b473554884a93cead2"),
    "new": ("068dafc17784fdbaf819a7237cdd64dbcd466c7a", "6d986c320372f3b63c554c0d785665fb7b2bf26e"),
}
OFFICIAL = ("2524254", "0df066eb58c9c94081e4db1db997bb4fdd5f7eba20dc4ec9eadcbd1c76683bc5",
            "01fe8ce2d194784775fe5b3a73b46df8e8ea2b165b66cc94ba8a9f2156d422e0")
HEX = r"[0-9a-f]{64}"


def packages(path):
    check(path.is_file() and not path.is_symlink() and path.stat().st_size < 2000, "invalid-package-provenance")
    rows = [line.split("\t") for line in path.read_text().splitlines()]
    source = [["source", name, *pins] for name, pins in COMMIT_PINS.items()]
    official = ["official-reference", APP, "0.6.0", "600", *OFFICIAL]
    check(len(rows) == 5 and rows[:3] == [*source, official], "invalid-package-provenance")
    for row, label, version, code in zip(rows[3:], ("old-test-cert", "new-test-cert"), ("0.6.0", "0.7.0"), ("600", "700")):
        check(len(row) == 7 and row[:4] == [label, APP, version, code] and re.fullmatch(r"[1-9][0-9]{0,7}", row[4])
              and all(re.fullmatch(HEX, value) for value in row[5:]), "invalid-package-provenance")
    check(rows[3][6] == rows[4][6] != OFFICIAL[2] and rows[3][5] != rows[4][5]
          and all(row[5] != OFFICIAL[1] for row in rows[3:]), "invalid-test-certificate-provenance")
    return rows[3:]


def reply_region(frame, reply):
    if not UpgradeQa.reply_visible(frame, reply):
        return None
    windows = frame.root.findall("node")
    if len(windows) != 1 or windows[0].get("package") != APP:
        return None
    reply_node, = [n for n in frame.nodes if n["text"] == reply]
    bounds = Frame.bounds(reply_node)
    window = Frame.bounds(windows[0].attrib)
    toolbar = Frame.bounds(frame.labeled("Back"))
    composer = Frame.bounds(frame.labeled(reading["COMPOSER"]))
    x1, y1, x2, y2 = bounds
    if not (window[0] <= x1 < x2 <= window[2] and window[1] <= toolbar[3] <= y1 < y2 <= composer[1] <= window[3]):
        return None
    for n in frame.all_nodes:
        if n is not reply_node and (n["package"] != APP or n["text"] or n["content-desc"]):
            x, y, xx, yy = Frame.bounds(n)
            if max(x, x1) < min(xx, x2) and max(y, y1) < min(yy, y2):
                return None
    return bounds, window, (toolbar[3], composer[1])


def reply_pixels(raw, bounds, window):
    # Only the real PNG's verified synthetic reply rectangle is kept, at native pixels.
    width, height = png_size(raw, max_bytes=16_000_000)
    x, y, x2, y2 = bounds
    check(0 <= window[0] <= x < x2 <= window[2] <= width and
          0 <= window[1] <= y < y2 <= window[3] <= height, "unsafe-reply-region")
    w, h = x2 - x, y2 - y
    result = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "png_pipe", "-i", "pipe:0",
                             "-vf", f"crop={w}:{h}:{x}:{y}:exact=1", "-map_metadata", "-1", "-pix_fmt", "rgb24",
                             "-frames:v", "1", "-threads", "1", "-c:v", "png", "-f", "image2pipe", "pipe:1"],
                            input=raw, capture_output=True, timeout=10)
    check(result.returncode == 0 and sanitized_png_size(result.stdout) == (w, h), "reply-redaction-failed")
    decode = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "png_pipe", "-i", "pipe:0",
                             "-pix_fmt", "rgb24", "-frames:v", "1", "-f", "rawvideo", "pipe:1"],
                            input=result.stdout, capture_output=True, timeout=10)
    rgb = decode.stdout
    check(decode.returncode == 0 and len(rgb) == w * h * 3 and
          sum(v >= 160 for v in rgb[::3]) >= 20 and sum(v <= 70 for v in rgb[::3]) >= 20, "reply-pixels-not-legible")
    return result.stdout


def sanitized_png_size(raw):
    size = png_size(raw)
    allowed = {b"IHDR": 13, b"pHYs": 9, b"sRGB": 1, b"cHRM": 32, b"gAMA": 4, b"IEND": 0}
    pos = 8
    while pos < len(raw):
        n = int.from_bytes(raw[pos:pos+4], "big")
        chunk = raw[pos+4:pos+8]
        check(pos + 12 + n <= len(raw) and (chunk == b"IDAT" or allowed.get(chunk) == n), "unsafe-png-chunk")
        pos += 12 + n
    return size


def png_size(raw, max_bytes=1_000_000):
    check(len(raw) <= max_bytes and len(raw) > 45 and raw[:16] == PNG_HEADER + b"\x00\x00\x00\x0dIHDR"
          and raw[-12:] == b"\x00\x00\x00\x00IEND\xaeB`\x82", "invalid-png")
    size = tuple(int.from_bytes(raw[n:n+4], "big") for n in (16, 20))
    check(all(0 < d <= 4096 for d in size), "invalid-png")
    return size


STAGES = (
    "device-verified", "fixture-ready", "old-installed", "fresh-launch", "old-login", "old-settings",
    "old-position", "old-cold-launch", "old-cold-settings", "old-cold-auth", "old-cold-position", "new-installed",
    "new-cold-launch", "new-cold-settings", "new-cold-auth", "new-position", "retention-sealed", "send-armed",
    "send-tapped", "prompt-confirmed", "reply-visible", "cleanup-complete",
)
PIXEL_RESULTS = {"not-needed", "not-observed", "redacted-pixels-saved", "capture-invalid", "capture-unavailable", "redaction-failed"}
TIMEOUTS = {
    "stored account chat list": "stored-chat-list-timeout",
    "Login with two fields": "login-fields-timeout",
    "original test account chat list": "login-not-confirmed",
    "same stored login and a new saved-thread snapshot": "reopened-snapshot-timeout",
    "stable off-tail saved messages and the exact unsent draft": "anchor-or-draft",
    "candidate subscribed to the original thread": "thread-subscription-timeout",
    "one authenticated Send and cleared draft": "prompt-or-draft-clear-timeout",
    "unique new assistant reply without a new scroll": "reply-visibility-timeout",
}
CONTRACT_FAILURES = {
    "Fixture observed an unexpected synthetic mutation": "unexpected-mutation",
    "Fixture observed more than one prompt POST": "duplicate-upgrade-prompt",
    "Transcript changed without an accepted prompt": "retained-history-changed",
    "The accepted prompt does not match the authenticated plain-text draft and original thread": "invalid-accepted-prompt",
    "Fixture did not append exactly one user and assistant turn to the unchanged original transcript": "invalid-appended-turn",
    "An unexpected draft replaced the sent text": "draft-changed",
    "Reopened original thread did not read back the acknowledged synchronized draft": "draft-not-synced",
    "Unexpected re-login or missing original login": "account-or-thread-changed",
}
REASONS = PROMPT_REJECTIONS | INSTALLER["REASONS"] | set(TIMEOUTS.values()) | set(CONTRACT_FAILURES.values()) | {
    "premature-prompt-post", "fixture-mutation-before-send", "retained-history-changed",
    "foreground-not-confirmed", "no-frame", "anchor-or-draft", "reply-before-send", "send-label-count", "no-click-owner",
    "wrong-composer", "disabled-control", "ambiguous-owner", "invalid-bounds", "draft-changed", "fixture-not-pristine",
    "fixture-not-pristine-after-launch", "prior-install-present", "ime-obstructs-old-position", "preinstall-query-error",
    "draft-not-synced", "host-apk-mismatch", "kvm-unavailable", "expected-exclusive-emulator",
    "unexpected-emulator", "unverified-run-provenance", "fixture-exited", "reverse-cleanup-failed", "not-a-cold-process",
    "launch-not-confirmed", "connect-probe-error", "connect-timeout-no-frame", "connect-timeout-no-match",
    "connect-not-observed", "cold-launch-not-confirmed", "resumed-main-not-confirmed", "focused-main-not-confirmed",
    "process-not-confirmed", "unsafe-reply-region", "reply-frame-changed", "final-reply-changed", "account-or-thread-changed",
    "sse-turn-not-confirmed", "reply-redaction-failed", "reply-pixels-not-legible", "invalid-png", "unsafe-png-chunk",
    "invalid-package-provenance", "invalid-test-certificate-provenance", "device-budget-exhausted", "probe-timeout",
    "uiautomator-invalid-xml", "adb-or-contract-error", "probe-error", "device-script-not-observed", "device-script-interrupted",
}
POSITIONS = "visibleRowsRelativeToToolbarPx priorRows allowedShiftPx draftSha256 draftWrites syncedDraftReads promptAttempts"
AUTH = "login me threadSnapshots sameHostAndRevision meBefore threadSnapshotsBefore syncedDraftReadsBefore syncedDraftReads"
SETTINGS = "appearance language proof"
COLD_LAUNCH = "processBefore launch end"
INSTALL = "installMode package versionName versionCode bytes hostSha256 deviceSha256 firstInstallTime uid installation"
FIELDS = {
    "device-verified": "api abi avd runId attempt qaSha qaTree", "fixture-ready": "threadRows loopbackReverse promptAttempts",
    "old-installed": INSTALL, "new-installed": INSTALL,
    "fresh-launch": f"leg reason {COLD_LAUNCH} ui connectLastFrame validFrames titleEverSeen oneFieldEverSeen pixels",
    "old-login": "login", "old-settings": SETTINGS, "old-cold-settings": SETTINGS, "new-cold-settings": SETTINGS,
    "old-position": POSITIONS, "old-cold-position": POSITIONS, "new-position": POSITIONS,
    "old-cold-launch": COLD_LAUNCH, "new-cold-launch": COLD_LAUNCH, "old-cold-auth": AUTH, "new-cold-auth": AUTH,
    "retention-sealed": "promptAttempts blockedWrites draftSha256 draftWrites syncedDraftReads transcript",
    "send-armed": "promptAttempts", "send-tapped": "control session tapBoundsPx", "prompt-confirmed": "promptAttempts draftCleared",
    "reply-visible": "reply replyBoundsPx windowBoundsPx viewportYBoundsPx replyPngSha256 promptAttempts accepted transcript draftCleared login shortSnapshots sseRows",
    "cleanup-complete": "fixtureStopped reverseRemoved deviceDumpRemoved", "passed": "testCertOnly",
    "failed": "at reason pixels notProven installation cold lastUi lastPrompt",
}
NESTED = {
    "cold": COLD_LAUNCH,
    "lastUi": "at appNodes chats thread offTail draftVisible sendLabel replyNodes",
    "lastPrompt": "at promptAttempts acceptedPrompt addedRows draftCleared blockedWrites",
    "launch": "amStatus launchState reportedActivity", "end": "resumedActivity focusedWindow process",
    "connectLastFrame": "title editFields matches appNodes connectLabel",
    "accepted": "session sessionCookie csrfCookieAndHeader textSha256 requestIdSha256 attachmentCount behavior",
    "transcript": "sessions threadRows savedPrefixSha256 shortRows shortSha256 added", "added": "role textSha256",
}
FIXED_STRINGS = REASONS | PIXEL_RESULTS | set(STAGES) | {APP, STARTUP["AVD"], "x86_64", "0.6.0", "0.7.0", "fresh", "replace",
    "fresh-install", "absent", "live", "unavailable", "ok", "not-ok", "unreported", "command-error", "command-timeout",
    "cold", "warm", "hot", "unknown", "main-activity", "other-app-activity", "other-package", "non-activity-window",
    "system-error-dialog", "no-focus", "connect-confirmed", "matched", "not-run", "timeout-no-match", "timeout-no-frame",
    "Dark", "English", "rendered-thumbs", "Send", "thread", "short", "user", "assistant",
}


def validate_event(stage, proof):
    check(stage in FIELDS and set(proof) == set(FIELDS[stage].split()), "invalid-event-schema")

    def validate(key, value):
        if key == "installation":
            check((stage == "failed" and value is None) or INSTALLER["valid_shape"](value), "invalid-install-proof")
            return
        if isinstance(value, dict):
            if key in ("priorRows", "visibleRowsRelativeToToolbarPx"):
                check(len(value) >= 2 and all(str(n).isdigit() and 73 <= int(n) <= 92 and type(y) is int
                                              and 0 < y <= 4096 for n, y in value.items()), "invalid-position-proof")
                return
            check(key in NESTED and set(value) == set(NESTED[key].split()), "invalid-event-schema")
            for k, v in value.items():
                validate(k, v)
        elif isinstance(value, (tuple, list)):
            check(len(value) <= len(STAGES), "invalid-event-value")
            for item in value:
                validate(key, item)
        elif isinstance(value, str):
            patterns = {"qaSha": r"[a-f0-9]{40}", "qaTree": r"[a-f0-9]{40}", "firstInstallTime":
                        r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}", "reply": re.escape(REPLY_PREFIX) + r"[0-9a-f]{12}"}
            pattern = HEX if key.endswith("Sha256") else patterns.get(key)
            check(re.fullmatch(pattern, value) if pattern else value in FIXED_STRINGS, "invalid-event-value")
        else:
            check(value is None or type(value) is bool or (type(value) is int and 0 <= value < 2**63), "invalid-event-value")

    for key, value in proof.items():
        validate(key, value)


def emit(out, stage, **proof):
    validate_event(stage, proof)
    with (out / "rehearsal.jsonl").open("a") as stream:
        stream.write(json.dumps({"stage": stage, "utc": datetime.now(timezone.utc).isoformat(), **proof}) + "\n")
    print(stage, proof["reason"] if stage == "failed" else "", flush=True)


def timeline(out):
    path = out / "rehearsal.jsonl"
    if not path.exists():
        return []
    check(path.stat().st_size < 40_000 and not path.is_symlink(), "invalid-timeline")
    lines = path.read_text().splitlines()
    events = [json.loads(line) for line in lines]
    check(lines == [json.dumps(e) for e in events], "invalid-timeline")
    for event in events:
        proof = dict(event)
        stage = proof.pop("stage")
        utc = proof.pop("utc")
        check(re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{6})?\+00:00", utc), "invalid-event-time")
        validate_event(stage, proof)
    return events


def unproven(events):
    recorded = [event["stage"] for event in events]
    n = len(recorded)
    check(tuple(recorded) == STAGES[:n], "invalid-stage-order")
    if n and recorded[-1] == "fresh-launch" and events[-1]["reason"] != "connect-confirmed":
        n -= 1
    elif n > STAGES.index("fresh-launch"):
        check(events[STAGES.index("fresh-launch")]["reason"] == "connect-confirmed", "fresh-launch-not-proven")
    return list(STAGES[n:])


def seal_failure(out, at, reason, pixels, qa=None):
    pending = unproven(timeline(out))
    emit(out, "failed", at=at, reason=reason, pixels=pixels, notProven=pending,
         installation=qa.installation if qa else None, cold=qa.cold if qa else None,
         lastUi=qa.last_ui if qa else None, lastPrompt=qa.last_prompt if qa else None)


def check_artifacts(out, fill_interrupted=False):
    check(not out.is_symlink() and all(p.name in {"packages.tsv", "rehearsal.jsonl", "reply.png", "failure.png"}
                                       and p.is_file() and not p.is_symlink() for p in out.iterdir()), "unexpected-artifact")
    old, new = packages(out / "packages.tsv")
    events = timeline(out)
    if fill_interrupted and (not events or events[-1]["stage"] not in ("passed", "failed")):
        pending = unproven(events)
        pixels = "redacted-pixels-saved" if (out / "failure.png").is_file() else "not-observed"
        seal_failure(out, pending[0] if pending else "cleanup-complete",
                     "device-script-interrupted" if events else "device-script-not-observed", pixels)
        events = timeline(out)
    check(events and events[-1]["stage"] in ("passed", "failed"), "missing-terminal-result")
    pending = unproven(events[:-1])
    last = events[-1]
    failure = out / "failure.png"
    if last["stage"] == "passed":
        check(not pending and last["testCertOnly"] is True and not failure.exists(), "incomplete-pass")
    else:
        check(last["at"] in STAGES and last["reason"] in REASONS and last["pixels"] in PIXEL_RESULTS - {"not-needed"}
              and last["notProven"] == pending, "invalid-failure-result")
        check(failure.exists() == (last["pixels"] == "redacted-pixels-saved"), "failure-artifact-mismatch")
        if failure.exists():
            check(sanitized_png_size(failure.read_bytes()) == (240, 480), "unsafe-failure-artifact")
    completed = {e["stage"]: e for e in events[:-1]}
    if e := completed.get("device-verified"):
        check(e["api"] == 35 and e["abi"] == "x86_64" and e["avd"] == STARTUP["AVD"] and
              str(e["runId"]) == os.environ["GITHUB_RUN_ID"] and str(e["attempt"]) == os.environ["GITHUB_RUN_ATTEMPT"] == "1" and
              e["qaSha"] == os.environ["GITHUB_SHA"] == os.environ["QA_SHA"] and e["qaTree"] == os.environ["QA_TREE"],
              "unverified-run-provenance")
    if e := completed.get("fixture-ready"):
        check(e["threadRows"] == 96 and e["loopbackReverse"] is True and e["promptAttempts"] == 0, "invalid-fixture")
    if last["stage"] == "failed":
        if last["at"] in ("old-installed", "new-installed"):
            check(pending and last["at"] == pending[0] and not failure.exists(), "invalid-install-failure")
        if last["installation"] is not None or last["reason"] in INSTALLER["REASONS"]:
            check(last["at"] in ("old-installed", "new-installed"), "invalid-install-failure")
            prior = completed.get("old-installed")
            check(INSTALLER["validate"](last["installation"], new if prior else old, prior, last["reason"]),
                  "invalid-install-failure")
    for stage, row, mode in (("old-installed", old, "fresh"), ("new-installed", new, "replace")):
        if e := completed.get(stage):
            obs = e["installation"]
            prior = completed["old-installed"] if mode == "replace" else None
            check(INSTALLER["validate"](obs, row, prior, None) and obs["uid"] == e["uid"] and
                  obs["firstInstallTime"] == e["firstInstallTime"], "invalid-install-proof")
            check(e["installMode"] == mode and e["package"] == APP and e["versionName"] == row[2]
                  and e["versionCode"] == int(row[3]) and e["bytes"] == int(row[4])
                  and e["hostSha256"] == e["deviceSha256"] == row[5], "install-provenance-mismatch")
    if e := completed.get("new-installed"):
        a = completed["old-installed"]
        check((a["uid"], a["firstInstallTime"]) == (e["uid"], e["firstInstallTime"]), "install-identity-changed")
    if e := completed.get("fresh-launch"):
        if e["reason"] == "connect-confirmed":
            frame = e["connectLastFrame"]
            check(e["leg"] == "fresh-install" and e["processBefore"] == "absent" and e["launch"] == COLD and
                  e["end"] == FRONT and e["ui"] == "matched" and e["validFrames"] > 0 and frame["title"] is True and
                  frame["editFields"] == 1 and frame["matches"] is True and e["pixels"] == "not-needed", "invalid-launch")
    if e := completed.get("old-login"):
        check(e["login"] == 1, "invalid-login")
    for stage in ("old-settings", "old-cold-settings", "new-cold-settings"):
        if e := completed.get(stage):
            check((e["appearance"], e["language"], e["proof"]) == ("Dark", "English", "rendered-thumbs"), "invalid-settings")
    if e := completed.get("old-position"):
        check(e["priorRows"] is None and e["allowedShiftPx"] == 0 and e["draftSha256"] == DRAFT_SHA and
              e["draftWrites"] > 0 and e["promptAttempts"] == 0, "invalid-position-proof")
    if e := completed.get("retention-sealed"):
        history = e["transcript"]
        check(e["promptAttempts"] == e["blockedWrites"] == 0 and e["draftSha256"] == DRAFT_SHA and
              e["draftWrites"] > 0 and e["syncedDraftReads"] >= 2 and history["sessions"] == ["thread", "short"] and
              history["threadRows"] == 96 and history["shortRows"] == 1 and history["added"] == [], "invalid-retention-seal")
    if e := completed.get("send-armed"):
        check(e["promptAttempts"] == 0, "invalid-send-arm")
    if e := completed.get("send-tapped"):
        a, b, c, d = e["tapBoundsPx"]
        check(e["control"] == "Send" and e["session"] == "thread" and a < c and b < d, "invalid-send-proof")
    if e := completed.get("prompt-confirmed"):
        check(e["promptAttempts"] == 1 and e["draftCleared"] is True, "invalid-prompt-proof")
    if e := completed.get("cleanup-complete"):
        check(e["fixtureStopped"] is e["reverseRemoved"] is e["deviceDumpRemoved"] is True, "invalid-cleanup-proof")
    for leg in ("old-cold", "new-cold"):
        if e := completed.get(f"{leg}-launch"):
            check(e["processBefore"] == "absent" and e["launch"] == COLD and e["end"] == FRONT, "invalid-launch")
        if e := completed.get(f"{leg}-auth"):
            check(e["login"] == 1 and e["me"] > e["meBefore"] and e["threadSnapshots"] > e["threadSnapshotsBefore"] and
                  e["syncedDraftReads"] > e["syncedDraftReadsBefore"] and e["sameHostAndRevision"] is True, "invalid-auth-proof")
    for stage, base, tol in (("old-cold-position", "old-position", 12), ("new-position", "old-cold-position", 48)):
        if e := completed.get(stage):
            rows = completed[base]["visibleRowsRelativeToToolbarPx"]
            observed = e["visibleRowsRelativeToToolbarPx"]
            check(e["priorRows"] == rows and e["allowedShiftPx"] == tol and e["draftSha256"] == DRAFT_SHA and
                  sum(n in observed and abs(observed[n] - y) <= tol for n, y in rows.items()) >= 2 and
                  e["promptAttempts"] == 0, "invalid-position-proof")
    reply_file = out / "reply.png"
    e = completed.get("reply-visible")
    check(reply_file.exists() == bool(e), "reply-artifact-mismatch")
    if e:
        png = reply_file.read_bytes()
        a, b, c, d = e["replyBoundsPx"]
        x, y, rx, by = e["windowBoundsPx"]
        top, bottom = e["viewportYBoundsPx"]
        sealed = completed["retention-sealed"]["transcript"]
        accepted = e["accepted"]
        check(e["reply"] == REPLY_PREFIX + accepted["requestIdSha256"][:12] and e["promptAttempts"] == 1 and
              e["draftCleared"] is True and e["login"] == 1 and e["sseRows"] == 2 and e["shortSnapshots"] == 0 and
              accepted == {"session": "thread", "sessionCookie": True, "csrfCookieAndHeader": True,
                           "textSha256": DRAFT_SHA, "requestIdSha256": accepted["requestIdSha256"],
                           "attachmentCount": 0, "behavior": None} and e["transcript"] == {
                  **sealed, "threadRows": 98, "added": [{"role": "user", "textSha256": DRAFT_SHA},
                      {"role": "assistant", "textSha256": sha256(e["reply"].encode()).hexdigest()}]}, "invalid-reply-proof")
        check(x <= a < c <= rx and y <= top <= b < d <= bottom <= by, "invalid-reply-bounds")
        check(sanitized_png_size(png) == (c - a, d - b) and sha256(png).hexdigest() == e["replyPngSha256"], "reply-artifact-mismatch")


def cause(exc):
    if isinstance(exc, (ProbeFailure, STARTUP["Rejected"])) and str(exc) in REASONS:
        return str(exc)
    if isinstance(exc, subprocess.TimeoutExpired):
        return "probe-timeout"
    if isinstance(exc, ET.ParseError):
        return "uiautomator-invalid-xml"
    if isinstance(exc, RuntimeError):
        if str(exc).startswith("Timed out: "):
            return TIMEOUTS.get(str(exc).removeprefix("Timed out: "), "probe-timeout")
        return CONTRACT_FAILURES.get(str(exc), "adb-or-contract-error")
    return "probe-error"


def rehearse(temp, out):
    at = "device-verified"
    pixels = None
    qa = None
    ready = False

    def budget(*_):
        raise ProbeFailure("device-budget-exhausted")

    def seal(exc):
        nonlocal pixels
        if pixels is None:
            reason = cause(exc)
            # Installation is diagnosed by the command and package observations, not launcher pixels.
            if not ready or at in ("old-installed", "new-installed"):
                pixels = "not-observed"
            else:
                pixels = (qa.failure_pixels if qa else None) or STARTUP["preserve_failure"](out)
            seal_failure(out, at, reason, pixels, qa)

    try:
        old, new = packages(out / "packages.tsv")
        STARTUP["verified_device"](lambda stage, **values: emit(out, stage, **values))
        ready = True
        at = "fixture-ready"
        signal.signal(signal.SIGALRM, budget)
        signal.alarm(11 * 60)
        with STARTUP["fixture"](temp) as (origin, control):
            qa = UpgradeQa(out, control)
            qa.origin = origin
            try:
                qa.replace((temp / "old.apk", old), (temp / "new.apk", new))
                at = "cleanup-complete"
            except Exception as exc:
                signal.alarm(0)
                at = qa.stage
                seal(exc)
                raise
            finally:
                adb("shell", "rm", "-f", reading["DUMP"])
        emit(out, at, fixtureStopped=True, reverseRemoved=True, deviceDumpRemoved=True)
        emit(out, "passed", testCertOnly=True)
        return 0
    except Exception as exc:
        seal(exc)
        return 1
    finally:
        signal.alarm(0)


def redaction_selftest():
    check(STARTUP["verify_redaction"]() == 0, "failure-redaction-unavailable")
    # Toolchain preflight only, never an artifact or substitute for visible device pixels.
    result = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "color=black:s=64x32",
                             "-vf", "drawbox=24:10:15:7:white:t=fill", "-frames:v", "1", "-threads", "1",
                             "-pix_fmt", "rgb24", "-c:v", "png", "-f", "image2pipe", "pipe:1"], capture_output=True, timeout=10)
    check(result.returncode == 0 and png_size(reply_pixels(result.stdout, (20, 8, 48, 24), (0, 0, 64, 32))) == (28, 16),
          "reply-redaction-unavailable")


def main():
    mode = sys.argv[1:]
    os.umask(0o077)
    try:
        if mode == ["--check-redaction"]:
            redaction_selftest()
            return 0
        temp = Path(os.environ["RUNNER_TEMP"]) / "r16-test-cert-private"
        out = Path(os.environ["RUNNER_TEMP"]) / "r16-test-cert-evidence"
        if mode == ["--seal-build"]:
            path = temp / "packages.tsv"
            packages(path)
            (out / path.name).write_bytes(path.read_bytes())
        elif mode == ["--check-artifacts"]:
            check_artifacts(out, fill_interrupted=True)
        elif not mode:
            with (temp / "probe-started").open("x"):
                pass
            check(not (out / "rehearsal.jsonl").exists(), "device-script-interrupted")
            return rehearse(temp, out)
        else:
            return 1
        return 0
    except Exception:
        # No exception text, traceback, adb output, fixture response or filesystem path leaves the runner.
        print("::error::test-cert-evidence-or-redaction-rejected", flush=True)
        return 1


if __name__ == "__main__":
    sys.exit(main())
