#!/usr/bin/env python3
"""Host side of API 35 reading QA; no instrumentation owns the app process."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from urllib.request import ProxyHandler, Request, build_opener
from xml.etree import ElementTree as ET

APP = "dev.bangent.app"
RECEIVER = "dev.bangent.qa.markdown"
RECEIVER_LABEL = "Bangent QA Receiver"
RECEIVER_ACTIVITY = f"{RECEIVER}/{RECEIVER}.MarkdownReceiver"
MARKDOWN_MIME = "text/markdown"
SHARE_OPENED = "Share sheet opened."
EXPORT_LIMIT = "History exceeds the export limit."
EXPORT_STATUS = {
    SHARE_OPENED: "opened",
    EXPORT_LIMIT: "limit",
    "Reading complete history…": "reading",
    "No saved messages to export.": "empty",
    "History changed. Start the export again.": "changed",
    "Saved history is not ready.": "not-ready",
    "Could not read the complete history.": "read-failed",
    "Could not share the Markdown file.": "share-failed",
    "Export cancelled.": "cancelled",
}
CHOOSER_CLASSES = ("ChooserActivity", "ChooserActivityLauncher")
MATCH_DEFAULT_ONLY = "65536"
MAIN_ACTIVITY = f"{APP}/{APP}.MainActivity"
ALPHA, BETA = "Reading Alpha", "Reading Beta"
PILL = "Scroll to bottom"
COMPOSER = "Message Bangent…"
DUMP = "/data/local/tmp/bangent-reading-qa.xml"
LOOPBACK = build_opener(ProxyHandler({}))


def require(test, message):
    if not test:
        raise RuntimeError(message)


def until(description, predicate, seconds=30):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = predicate()
        if value is not None:
            return value
        time.sleep(0.2)
    raise RuntimeError(f"Timed out: {description}")


def adb(*args, timeout=15, binary=False):
    result = subprocess.run(["adb", *args], capture_output=True, timeout=timeout)
    require(result.returncode == 0, f"adb {args[:2]}: {result.stderr.decode(errors='replace').strip() or result.stdout.decode(errors='replace').strip()}")
    return result.stdout if binary else result.stdout.decode().strip()


def component_name(value):
    match = re.fullmatch(r"([\w.]+)/([\w.$]+)", value, flags=re.ASCII)
    if not match:
        return None
    package, activity = match.groups()
    return f"{package}/{package + activity if activity.startswith('.') else activity}"


def foreground_activity(output):
    entries = re.findall(r"(?m)^[ \t]*(topResumedActivity|mResumedActivity)[ \t]*[:=][ \t]*([^\n]*)", output)
    for key in ("topResumedActivity", "mResumedActivity"):
        records = [line for kind, line in entries if kind == key]
        if records:
            components = {component_name(match[1]) for line in records
                          if (match := re.search(r"\bu\d+ (\S+)\s", line))}
            return next(iter(components)) if len(components) == 1 else None
    return None


def probe_adb(*args):
    try:
        return adb(*args, timeout=5)
    except (RuntimeError, subprocess.TimeoutExpired):
        return None


def system_package(package):
    output = probe_adb("shell", "pm", "list", "packages", "-s", "--user", "current", package)
    return None if output is None else f"package:{package}" in output.splitlines()


def query_activity(command, action, *args):
    return probe_adb("shell", "cmd", "package", command, "--components", "--query-flags", MATCH_DEFAULT_ONLY,
                     "--user", "current", "-a", f"android.intent.action.{action}", *args)


def chooser_probe():
    resolved = query_activity("resolve-activity", "CHOOSER")
    component = component_name(resolved) if resolved else None
    system = system_package(component.split("/", 1)[0]) if component else None
    candidates = query_activity("query-activities", "SEND", "-t", MARKDOWN_MIME)
    components = {component_name(line) for line in candidates.splitlines()} if candidates else set()
    return {
        "systemResolution": component if system else None,
        "resolutionStatus": ("no-match" if resolved == "No activity found" else
                             "unavailable" if not component or system is None else
                             "not-system" if not system else
                             "chooser" if component.split(".")[-1] in CHOOSER_CLASSES else "other-system-activity"),
        "receiverCandidate": (RECEIVER_ACTIVITY in components
                              if (components and None not in components) or candidates == "No activities found" else None),
    }


def trusted_chooser(probe, foreground):
    if probe["resolutionStatus"] != "chooser" or not foreground:
        return False
    resolved = probe["systemResolution"]
    return foreground == resolved or (
        resolved.endswith(".ChooserActivityLauncher") and foreground == resolved.removesuffix("Launcher"))


class Frame:
    def __init__(self, xml):
        self.xml = xml
        self.root = ET.fromstring(xml)
        self.all_nodes = [node.attrib for node in self.root.iter("node")]
        self.nodes = [node for node in self.all_nodes if node["package"] == APP]

    @staticmethod
    def bounds(node):
        return tuple(map(int, re.findall(r"\d+", node["bounds"])))

    def labeled(self, label):
        for node in self.nodes:
            if label in (node["text"], node["content-desc"]):
                return node
        # A session row can expose the title and date as one accessibility node.
        if label in (ALPHA, BETA):
            return next((n for n in self.nodes if n["text"].startswith((f"{label},", f"{label}\n"))), None)
        return None

    def chooser_ui(self, package):
        def resources(ident):
            return (f"android:id/{ident}", f"{package}:id/{ident}")

        def labels(node):
            return (node.get("text", ""), node.get("content-desc", ""))

        nodes = [node for node in self.root.iter("node") if node.get("package") == package]
        targets, grids = [], []
        for node in nodes:
            bounds = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", node.get("bounds", ""))
            if not bounds or node.get("enabled") != "true":
                continue
            x1, y1, x2, y2 = map(int, bounds.groups())
            if x2 <= x1 or y2 <= y1:
                continue
            resource = node.get("resource-id")
            if resource in resources("item") and node.get("clickable") == "true":
                if RECEIVER_LABEL in labels(node) or any(
                    child.get("package") == package and child.get("resource-id") in resources("text1")
                    and RECEIVER_LABEL in labels(child) for child in node.iter("node") if child is not node
                ):
                    targets.append(node.attrib)
            if resource in resources("resolver_list") and node.get("scrollable") == "true" and y2 - y1 >= 120:
                grids.append(node.attrib)
        grid_count = sum(node.get("resource-id") in resources("resolver_list") for node in nodes)
        exact = sum(RECEIVER_LABEL in labels(node) for node in nodes)
        embedded = any(RECEIVER_LABEL in label and label != RECEIVER_LABEL for node in nodes for label in labels(node))
        hints = [code for label, code in (("Share Markdown", "title"),
                                          ("No apps can perform this action.", "no-apps"))
                 if any(label in labels(node) for node in nodes)]
        return targets, grids, {"chooserNodes": bool(nodes), "exactReceiverNodes": exact,
                                "eligibleTargetNodes": len(targets), "embeddedReceiverLabel": embedded,
                                "appGridNodes": grid_count, "scrollableAppGrids": len(grids), "hints": hints}

    def fields(self):
        return sorted((node for node in self.nodes if node["class"] == "android.widget.EditText"), key=lambda n: self.bounds(n)[1])

    def row(self, index):
        pattern = rf"^Saved {index}\b"
        rows = [node for node in self.nodes if re.match(pattern, node["text"])]
        require(len(rows) <= 1, f"Saved {index} appeared {len(rows)} times in one viewport")
        return next(iter(rows), None)

    def viewport(self, index):
        anchor, neighbor = self.row(index), self.row(index + 1)
        title = self.labeled(ALPHA)
        if neighbor is None or title is None or not self.labeled(PILL):
            return None
        # The stored row can be clipped. Measure the next visible message against the toolbar.
        y = self.bounds(neighbor)[1] - self.bounds(title)[1]
        return {"anchorText": anchor["text"] if anchor else None, "measuredText": neighbor["text"], "relativeY": y}


class ReadingQa:
    def __init__(self, out, share=False):
        self.out = out
        self.share = share
        self.origin = None
        self.last_frame = None
        self.timeline = {}
        self.share_probe = None

    def record(self, stage, **values):
        print(f"{stage}: {json.dumps(values, ensure_ascii=False)}", flush=True)
        self.timeline[stage] = values
        (self.out / "reading-evidence.json").write_text(json.dumps(self.timeline, indent=2, ensure_ascii=False) + "\n")

    def http(self, route="state", post=False):
        with LOOPBACK.open(Request(f"{self.origin}/qa/{route}", method="POST" if post else "GET"), timeout=5) as response:
            return json.load(response)

    def frame(self, quiet=False):
        # Never reuse a prior dump after a transient UiAutomation error.
        result = adb("shell", f"rm -f {DUMP}; uiautomator dump {DUMP}", timeout=20)
        if "dumped to" not in result:
            if not quiet:
                print(f"UI dump did not settle: {result}", flush=True)
            return None
        self.last_frame = Frame(adb("exec-out", "cat", DUMP, binary=True))
        return self.last_frame

    def diagnostic_frame(self):
        try:
            return self.frame(quiet=True)
        except (RuntimeError, ET.ParseError, subprocess.TimeoutExpired):
            return None

    @staticmethod
    def foreground():
        output = probe_adb("shell", "dumpsys", "activity", "activities")
        return foreground_activity(output) if output else None

    def foreground_label(self, component, verify_system=False):
        if component in (MAIN_ACTIVITY, RECEIVER_ACTIVITY):
            return component
        if component is None:
            return "unavailable"
        package, activity = component.split("/", 1)
        resolved = (self.share_probe or {}).get("systemResolution") or ""
        if package == resolved.split("/", 1)[0]:
            return component
        known_packages = ("android", "com.android.intentresolver", "com.google.android.intentresolver")
        if verify_system and (package in known_packages or activity.split(".")[-1] in CHOOSER_CLASSES):
            if system_package(package) is True:
                return component
        return "other"

    def ui(self, description, test):
        def read():
            frame = self.frame()
            return frame if frame and test(frame) else None
        return until(description, read)

    @staticmethod
    def tap(node):
        x1, y1, x2, y2 = Frame.bounds(node)
        require(x2 > x1 and y2 > y1, f"Target has empty bounds: {node}")
        adb("shell", "input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))

    def click(self, label):
        frame = self.ui(f"enabled {label}", lambda f: (f.labeled(label) or {}).get("enabled") == "true")
        self.tap(frame.labeled(label))

    @staticmethod
    def type_text(text):
        adb("shell", "input", "text", text)

    @staticmethod
    def back():
        adb("shell", "input", "keyevent", "KEYCODE_BACK")

    @staticmethod
    def launch():
        status = adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity", timeout=30)
        require("Status: ok" in status, status)

    @staticmethod
    def pid():
        return adb("shell", f'pidof {APP} || test "$?" -eq 1')

    def capture(self, name, frame=None):
        if frame is not None:
            (self.out / f"{name}.xml").write_bytes(frame.xml)
        png = adb("exec-out", "screencap", "-p", binary=True)
        require(png.startswith(b"\x89PNG\r\n\x1a\n"), f"No device PNG for {name}")
        (self.out / f"{name}.png").write_bytes(png)

    @staticmethod
    def bookmark():
        raw = adb("shell", f"run-as {APP} sh -c 'p=shared_prefs/bangent_reading.xml; if [ -f $p ]; then cat $p; fi'")
        if not raw:
            return None
        entries = json.loads(ET.fromstring(raw).findtext("string[@name='v1']", "[]"))
        require(len(entries) <= 1, "Fixture should have only one persisted reading position")
        return entries[0]["position"] if entries else None

    def mark(self, stage, indices):
        def read(frame):
            position = self.bookmark()
            if position is not None:
                index = int(position["block"][1:])
                if index in indices:
                    return frame.viewport(index)
            return None

        frame = self.ui(f"{stage}: saved, visible off-tail row in {indices}", read)
        position = self.bookmark()
        index = int(position["block"][1:])
        view = frame.viewport(index)
        require(index in indices and view is not None, "Reading position changed between UI and disk samples")
        self.capture(stage, frame)
        self.record(stage, position=position, viewport=view)
        return index, view

    def same_view(self, stage, mark, capture=False):
        index, expected = mark
        def matches(frame):
            actual = frame.viewport(index)
            return (actual and actual["measuredText"] == expected["measuredText"]
                    and abs(actual["relativeY"] - expected["relativeY"]) <= 2)

        frame = self.ui(f"{stage}: m{index} at {expected['relativeY']}±2 px from title", matches)
        if capture:
            self.capture(stage, frame)
        self.record(stage, position=self.bookmark(), viewport=frame.viewport(index), expectedY=expected["relativeY"])

    def swipe(self, frame, start, end):
        back = frame.labeled("Back")
        composer = frame.labeled(COMPOSER)
        require(back is not None and composer is not None, "Missing visible thread controls for swipe")
        left, _, right, top = Frame.bounds(back)
        _, bottom, _, _ = Frame.bounds(composer)
        require(bottom - top > 200, "Thread viewport unexpectedly small")
        x = (left + right) // 2
        y = lambda fraction: str(top + int((bottom - top) * fraction))
        adb("shell", "input", "swipe", str(x), y(start), str(x), y(end), "600")

    def reach_row(self, index):
        for drag in range(11):
            frame = self.ui("Alpha thread", lambda f: f.labeled(COMPOSER) and f.labeled("Back"))
            if frame.row(index):
                return frame
            if drag < 10:
                self.swipe(frame, 0.15, 0.85)
        raise RuntimeError(f"Did not reach Saved {index} after ten bounded drags")

    def history(self, *ends):
        requests = self.http()["requests"]
        expected = [{"id": "thread", "before": f"hist-a:{end}", "epoch": "hist-a", "trace": "summary"} for end in ends]
        require(requests == expected, f"Expected only these versioned reads {expected}, got {requests}")

    def reads(self):
        requests = self.http()["requests"]
        require(all(r["id"] == "thread" and r["epoch"] == "hist-a" and r["trace"] == "summary" for r in requests),
                f"Every page read is a summary page of this revision: {requests}")
        return [("after", int(r["after"].split(":")[1])) if "after" in r else ("before", int(r["before"].split(":")[1]))
                for r in requests]

    def settled_reads(self):
        """Reads once reading ahead has been quiet for a second."""
        last = [None, time.monotonic()]
        def quiet():
            current = self.reads()
            if current != last[0]:
                last[:] = [current, time.monotonic()]
            return current if time.monotonic() - last[1] >= 1 else None
        return until("reading ahead settled", quiet)

    def open_alpha(self):
        self.ui("chat list", lambda f: f.labeled("Chats") and f.labeled(ALPHA))
        self.click(ALPHA)

    def tail(self, label):
        def visible(frame):
            if isinstance(label, int):
                return frame.row(label) is not None and not frame.labeled(PILL)
            return frame.labeled(label) is not None and not frame.labeled(PILL)
        return self.ui(f"at tail with {label!r} visible", visible)

    def login(self):
        self.launch()
        first = self.ui("fresh Connect screen", lambda f: f.labeled("Your agent, your server") and len(f.fields()) == 1)
        self.tap(first.fields()[0])
        self.type_text(self.origin)
        self.back()  # Hide the IME so the submit target is fully visible.
        try:
            self.click("Connect")
            login = self.ui("Login screen with two fields", lambda f: f.labeled("Welcome back") and len(f.fields()) == 2)
        except (RuntimeError, subprocess.TimeoutExpired):
            if self.share:
                frame = self.diagnostic_frame()
                details = {"foreground": self.foreground_label(self.foreground()), "frameAvailable": frame is not None}
                if frame is not None:
                    labels = ("Your agent, your server", "Welcome back", "Create your account")
                    fields, connect = frame.fields(), frame.labeled("Connect")
                    details.update(screens=[code for label, code in zip(labels, ("connect", "login", "setup")) if frame.labeled(label)],
                                   fields=len(fields), fixtureAddressExact=any(node["text"] == self.origin for node in fields),
                                   connectEnabled=connect.get("enabled") == "true" if connect is not None else None,
                                   networkError=any(node["text"].startswith("Network error:") for node in frame.nodes),
                                   unreachable=bool(frame.labeled("Can’t reach that server. Check the address and your network.")),
                                   invalidAddress=bool(frame.labeled("Use an http:// or https:// address without a path.")))
                self.record("connect-failure", **details)
            raise
        self.tap(login.fields()[0])
        self.type_text("reading-fixture@example.test")
        password = self.ui("both login fields", lambda f: len(f.fields()) == 2).fields()[1]
        self.tap(password)
        self.type_text("round-nine-fixture-only")
        self.back()
        self.click("Sign in")

    @classmethod
    def resumed(cls, package, activity):
        component = cls.foreground()
        if component:
            app, name = component.split("/", 1)
            if re.fullmatch(package, app) and name.split(".")[-1] == activity:
                return component
        return None

    @staticmethod
    def uid(package):
        packages = adb("shell", "pm", "list", "packages", "-U", package)
        match = re.search(rf"(?m)^package:{re.escape(package)} uid:(\d+)$", packages)
        require(match, f"Missing package UID for {package}")
        return int(match[1])

    @staticmethod
    def receiver_log():
        output = adb("logcat", "-d", "-v", "raw", "-s", "BangentMarkdownQa:I", "*:S")
        lines = output.splitlines()
        require(not any(line.startswith("receive-error:") for line in lines), "QA receiver could not inspect its delivery")
        return lines.count("started"), [json.loads(line) for line in lines if line.startswith("{")]

    def request_share(self):
        self.click("More")
        self.click("Share Markdown")

    def chooser(self, stage):
        app_states = set()
        seen = {"trustedForegroundSamples": 0, "unavailableFrames": 0, "browseSwipes": 0}
        foreground = None
        frame = None
        chooser_ui = None

        def sample():
            nonlocal foreground, frame, chooser_ui
            frame = self.diagnostic_frame()
            foreground = self.foreground()
            trusted = trusted_chooser(self.share_probe, foreground)
            seen["trustedForegroundSamples"] += int(trusted)
            if frame is None:
                seen["unavailableFrames"] += 1
                return None
            if foreground == MAIN_ACTIVITY:
                states = {code for label, code in EXPORT_STATUS.items() if frame.labeled(label)}
                app_states.update(states)
                terminal = states - {"opened", "reading"}
                require(not terminal, f"Share reported a terminal app status: {', '.join(sorted(terminal))}")
            if not trusted:
                return None
            targets, grids, chooser_ui = frame.chooser_ui(foreground.split("/", 1)[0])
            if self.share_probe["receiverCandidate"] is not True:
                return None
            if len(targets) == 1:
                return foreground, targets[0]
            if not targets and not chooser_ui["exactReceiverNodes"] and len(grids) == 1 and seen["browseSwipes"] < 3:
                x1, y1, x2, y2 = Frame.bounds(grids[0])
                x = str((x1 + x2) // 2)
                height = y2 - y1
                adb("shell", "input", "swipe", x, str(y1 + height * 4 // 5), x, str(y1 + height // 5), "500")
                seen["browseSwipes"] += 1
            return None

        try:
            component, target = until("Android system chooser with the QA receiver", sample)
            if stage == "delivery":
                self.capture("share-chooser")
                frame = self.diagnostic_frame()
            foreground = self.foreground()
            require(foreground == component, "Trusted system chooser lost focus before interaction")
            if stage == "delivery":
                require(frame is not None, "Could not refresh the chooser UI before selection")
                targets, _, chooser_ui = frame.chooser_ui(component.split("/", 1)[0])
                require(len(targets) == 1, "QA receiver target changed before selection")
                target = targets[0]
            return component, target
        except (RuntimeError, subprocess.TimeoutExpired):
            self.record(f"chooser-{stage}-failure", foreground=self.foreground_label(foreground, verify_system=True),
                        frameAvailable=frame is not None, **seen, appStates=sorted(app_states), lastTrustedUi=chooser_ui)
            raise

    def close_share_status(self):
        self.ui("chooser returned to MainActivity (not a claim of delivery)",
                lambda f: f.labeled(SHARE_OPENED) and self.resumed(re.escape(APP), "MainActivity"))
        self.click("Close")

    def verify_export_reads(self, initial, expected, limit=False):
        state = self.http()
        require(state["requests"] == initial["requests"], "Sharing issued a reading-position/search history request")
        reads = state["exportReads"][len(initial["exportReads"]):]
        require([r["before"] for r in reads] == expected and all(r["id"] == "thread" for r in reads),
                f"Unexpected compact reads: {reads}")
        total = sum(r["bytes"] for r in reads)
        require((total > 8 * 1024 * 1024) == limit, f"Unexpected compact response byte budget: {total}")
        return {"reads": reads, "count": len(reads), "responseBytes": total, "summaryCount": len(state["requests"])}

    def share_round_trip(self):
        oracle = self.http("share-expected")
        require(1024 * 1024 < oracle["bytes"] < 8 * 1024 * 1024, "Fixture must exceed Binder text size without hitting the read limit")
        self.share_probe = chooser_probe()
        self.record("chooser-preflight", **self.share_probe)
        app_uid, receiver_uid = self.uid(APP), self.uid(RECEIVER)
        require(app_uid != receiver_uid, "Share receiver must be a different Linux UID")
        starts_before, reports_before = self.receiver_log()
        compact = [None] + [f"host-a:{end}" for end in (72, 48, 30, 24, 18, 12, 6)]

        initial = self.http()
        require(initial["exportReads"] == [], "Compact export reads were recorded before requesting Share Markdown")
        self.request_share()
        component, target = self.chooser("delivery")
        self.tap(target)
        self.ui("selected receiver displays its hash", lambda f: any(
            n["package"] == RECEIVER and oracle["sha256"] in n["text"] for n in f.all_nodes)
            and self.resumed(re.escape(RECEIVER), "MarkdownReceiver"))
        starts, reports = self.receiver_log()
        require(starts == starts_before + 1 and len(reports) == len(reports_before) + 1, "Expected just one receiver launch and one metadata result")
        result = reports[-1]
        require(result["uid"] == receiver_uid and result["bytes"] == oracle["bytes"] and result["sha256"] == oracle["sha256"],
                "Receiver UID or exact payload bytes differ from expected")
        for key in ("send", "markdown", "name", "clipMatchesStream", "readGrant", "writeDenied", "redactions"):
            require(result[key] is True, f"Receiver assertion failed: {key}")
        require(not result["extraText"] and not result["writeGrant"], "Share contains EXTRA_TEXT or a write grant")
        offsets = result["markerOffsets"]
        require(len(offsets) == 3 and 0 < offsets[0] < offsets[1] < offsets[2], "Missing, duplicate, or out-of-order markers")
        self.capture("share-receiver")
        self.record("share-delivered", chooser=component, senderUid=app_uid, receiver=result, markers=oracle["markers"],
                    **self.verify_export_reads(initial, compact))
        self.back()
        self.close_share_status()

        initial = self.http()
        self.request_share()
        component, _ = self.chooser("cancel")
        self.back()  # Dismiss the actual Android chooser without selecting a target.
        self.close_share_status()
        require(self.receiver_log() == (starts, reports), "Chooser cancellation launched the receiver")
        self.capture("share-cancelled")
        self.record("share-chooser-cancelled", chooser=component, receiverLaunchDelta=0, **self.verify_export_reads(initial, compact))

        require(self.http("share-limit", post=True)["shareLimit"], "Failed to arm oversized old compact page")
        initial = self.http()
        t0 = time.monotonic()
        self.request_share()

        def limit_ui(frame):
            foreground = self.foreground()
            chooser = foreground and foreground.rsplit(".", 1)[-1] in CHOOSER_CLASSES
            require(not chooser and not frame.labeled(SHARE_OPENED), "Oversized read opened a chooser or reported success")
            return frame.labeled(EXPORT_LIMIT) and foreground == MAIN_ACTIVITY

        self.ui("export limit reported in MainActivity without starting the chooser", limit_ui)
        observed_ms = round((time.monotonic() - t0) * 1000)
        require(observed_ms < 30_000, "Could not distinguish byte limit from the 30-second export timeout")
        self.ui("same explicit limit on a second UI sample", limit_ui)
        require(self.receiver_log() == (starts, reports), "Oversized read launched the receiver or delivered a prefix")
        self.capture("share-read-limit")
        self.record("share-read-limit", receiverLaunchDelta=0, ui=EXPORT_LIMIT, observedMs=observed_ms,
                    **self.verify_export_reads(initial, compact[:3], limit=True))
        self.click("Close")

    def same_version_resets(self, mark):
        index, baseline = mark
        original = until("live stream before same-version resets", self.active_stream)
        for run in range(1, 4):
            before_state = until("live stream before the next reset", self.active_stream)
            pre_frame = self.ui("thread before the next reset", lambda f: f.labeled(COMPOSER) and f.labeled(ALPHA))
            pre = self.bookmark()
            previous_view = pre_frame.viewport(index)
            t0 = time.monotonic()
            reset = self.http("reset", post=True)
            require(reset["listeners"] > 0 and (reset["host"], reset["revision"]) == (original["host"], original["revision"]),
                    "Same-version reset was not delivered to a live thread on the same version")

            def refetched():
                state = self.http()
                return state if state["snapshots"]["thread"] > before_state["snapshots"]["thread"] and state["threadSince"] == reset["cursor"] else None

            after_snapshot = until("same-version stream reconnected from refreshed snapshot", refetched)
            network_ms = round((time.monotonic() - t0) * 1000)
            frame = self.ui("MainActivity thread after same-version reset", lambda f: f.labeled(COMPOSER) and f.labeled(ALPHA))
            post = self.bookmark()
            actual = frame.viewport(index)
            visible = [int(m[1]) for n in frame.nodes if (m := re.match(r"^Saved (\d+)\b", n["text"]))]
            self.capture(f"same-version-reset-{run}")
            self.record(f"same-version-reset-{run}", version=reset, snapshotAndReconnectMs=network_ms,
                        observedMs=round((time.monotonic() - t0) * 1000), before=pre, after=post,
                        baselineY=baseline["relativeY"], beforeY=previous_view["relativeY"] if previous_view else None,
                        observedY=actual["relativeY"] if actual else None,
                        scrollToBottom=bool(frame.labeled(PILL)), visibleRows=visible,
                        shortWindowReads=self.http()["requests"][len(before_state["requests"]):],
                        snapshotDelta=after_snapshot["snapshots"]["thread"] - before_state["snapshots"]["thread"])
        return self.http()["requests"][len(original["requests"]):]

    def run(self):
        self.login()
        self.open_alpha()
        self.swipe(self.tail(95), 0.19, 0.61)
        mark = self.mark("cold-before", range(73, 92))
        before = self.http()
        self.history()
        old_pid = self.pid()
        require(old_pid.isdecimal(), f"Expected one running MainActivity PID, got {old_pid!r}")
        self.record("process-before", pid=old_pid, fixture=before)
        adb("shell", "am", "force-stop", APP)
        stopped = until("force-stop killed the app PID", lambda: {"pid": None} if self.pid() == "" else None, seconds=10)
        self.record("process-stopped", command=f"am force-stop {APP}", pid=stopped["pid"])
        self.launch()
        # No login and no storage reset after force-stop.
        self.open_alpha()
        new_pid = self.pid()
        require(new_pid.isdecimal() and new_pid != old_pid, f"Expected new PID after launch; before={old_pid}, after={new_pid}")
        self.same_view("cold-after", mark, capture=True)
        after = self.http()
        self.record("process-after", pid=new_pid, fixture=after)
        require((before["host"], before["revision"]) == (after["host"], after["revision"]), "Fixture changed during force-stop")
        require(before["auth"]["login"] == after["auth"]["login"] == 1 and after["auth"]["me"] > before["auth"]["me"], "Cold launch did not reverify the saved account without logging in")
        require(after["snapshots"]["thread"] > before["snapshots"]["thread"], "Cold launch did not read a fresh thread snapshot")
        self.history()

        self.click("Back")
        self.open_alpha()
        self.same_view("reopen", mark)
        self.click("Back")
        self.click(BETA)
        self.tail("Short independent chat")
        self.click("Back")
        self.open_alpha()
        self.same_view("aba", mark)
        self.history()
        self.record("in-summary-reopens", requests=self.http()["requests"])

        self.click("Search in chat")
        self.click("Search messages…")
        self.type_text("needle")
        self.click("Next match")
        self.ui("temporary saved match", lambda f: f.labeled("Saved history") and f.labeled("needle in an old saved message"))
        if self.share:
            self.capture("search-before-snapshot")
        self.back()
        self.ui("search remains open after returning from match", lambda f: f.labeled("Close search") and not f.labeled("Saved history"))
        self.back()
        self.ui("closed search", lambda f: not f.labeled("Close search") and f.labeled(PILL))
        self.same_view("search-return", mark, capture=self.share)
        self.history(3)
        self.click("Back")
        self.open_alpha()
        self.same_view("search-reopen", mark, capture=self.share)
        self.history(3)
        if self.share:
            self.share_round_trip()
            self.same_view("share-kept-reading-position", mark, capture=True)

        self.reach_row(72)
        until("reading ahead read the page above the snapshot", lambda: True if ("before", 72) in self.reads() else None)
        self.swipe(self.reach_row(48), 0.63, 0.37)
        old = self.mark("old-before", range(24, 67))
        scrolled = self.settled_reads()
        ahead = [end for _, end in scrolled[1:]]
        require(scrolled[0] == ("before", 3) and all(kind == "before" for kind, _ in scrolled)
                and ahead[0] == 72 and all(b < a for a, b in zip(ahead, ahead[1:])),
                f"Scrolling up reads each page above once, newest first: {scrolled}")
        self.record("scrolled-earlier", reads=scrolled)
        self.click("Back")
        self.open_alpha()
        self.same_view("old-after", old, capture=True)
        reopened = self.settled_reads()[len(scrolled):]
        require(reopened and reopened[0] == ("after", old[0] - 1) and len(set(reopened)) == len(reopened),
                f"Reopening reads forward from the saved row, then only reads ahead: {reopened}")
        self.record("old-window", reads=reopened, fixture=self.http())
        if self.share:
            self.same_version_resets(old)

        thread = self.ui("thread before following the tail", lambda f: f.labeled(COMPOSER) and f.labeled(ALPHA))
        require(self.share or thread.labeled(PILL), "A window apart from the tail offers the way back to it")
        if thread.labeled(PILL):
            self.tap(thread.labeled(PILL))
        self.tail(95)
        self.settled_reads()
        reading_requests = self.http()["requests"]
        pre_append = until("Alpha listening to host SSE", self.active_stream)
        first = self.http("append", post=True)
        self.tail(first["text"])
        second = self.http("append", post=True)
        followed = self.tail(second["text"])
        self.capture("sse-tail", followed)
        appended = self.http()
        deliveries = [item for item in appended["delivered"] if item["type"] == "message_end"]
        require([item["cursor"] for item in deliveries] == [first["cursor"], second["cursor"]] and all(item["listeners"] > 0 for item in deliveries), "Append events were not delivered over thread SSE")
        require(appended["snapshots"] == pre_append["snapshots"], "Live rows were loaded by a snapshot instead of followed over SSE")
        self.record("tail-followed", first=first, second=second, fixture=appended)
        require(appended["requests"] == reading_requests, "Following SSE to the tail added history reads")

        self.swipe(followed, 0.19, 0.61)
        self.mark("expired-before", range(74, 93))
        rotated = self.http("revision", post=True)
        frame = self.tail(second["text"])
        until("expired bookmark was cleared", lambda: True if self.bookmark() is None else None)
        self.capture("expired-after", frame)
        final = self.http()
        require(rotated["revision"] != appended["revision"] and rotated["host"] == appended["host"] and final["snapshots"]["thread"] > appended["snapshots"]["thread"], "Expected a fresh snapshot of the changed revision on the same host")
        require(final["requests"] == reading_requests, "Changed revision unexpectedly loaded historical pages")
        self.record("expired-returned-to-tail", version=rotated, fixture=final)

    def active_stream(self):
        state = self.http()
        return state if state["threadStreams"] > 0 else None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path)
    parser.add_argument("--receiver", type=Path, help="Disposable independently signed QA receiver APK")
    args = parser.parse_args()
    out = args.out / "reading"
    out.mkdir(parents=True, exist_ok=True)
    qa = ReadingQa(out, share=args.receiver is not None)
    reverse = None
    fixture = Path(__file__).with_name("reading-fixture.mjs")
    server = None
    verified_emulator = False
    installed_receiver = False
    try:
        serial = adb("get-serialno")
        api = adb("shell", "getprop", "ro.build.version.sdk")
        require(re.fullmatch(r"emulator-\d+", serial) and api == "35",
                f"Reading QA resets only an isolated API 35 emulator (got {serial}, API {api})")
        verified_emulator = True
        if args.receiver is not None:
            require("Success" in adb("install", str(args.receiver), timeout=45), "Could not install the disposable receiver")
            installed_receiver = True
        with (out / "fixture.log").open("w") as stream:
            server = subprocess.Popen(["bun", str(fixture)], stdout=stream, stderr=subprocess.STDOUT,
                                      env={**os.environ, "PORT": "0", "SHARE_QA": "1" if qa.share else "0"})

        def ready():
            log = (out / "fixture.log").read_text()
            require(server.poll() is None, f"Reading fixture exited: {log}")
            url = re.search(r" at (http://127\.0\.0\.1:\d+) ", log)
            return url[1] if url else None

        qa.origin = until("loopback fixture bound an available port", ready, seconds=10)
        endpoint = f"tcp:{qa.origin.rsplit(':', 1)[1]}"
        adb("reverse", "--no-rebind", endpoint, endpoint)
        reverse = endpoint
        qa.record("fixture", origin=qa.origin, pid=server.pid, emulator=serial, api=api)
        require(adb("shell", "pm", "clear", APP) == "Success", "Failed to initialize disposable fixture account")
        qa.run()
    except Exception:
        if verified_emulator:
            try:
                (out / "failed-fixture.json").write_text(json.dumps(qa.http(), indent=2) + "\n")
                if not qa.share:
                    (out / "logcat-reading.txt").write_text(adb("logcat", "-d", "-v", "threadtime") + "\n")
                    qa.capture("failed-screen", qa.last_frame)
            except Exception as error:
                print(f"Could not collect failure evidence: {error}", file=sys.stderr, flush=True)
        raise
    finally:
        if installed_receiver:
            try:
                require("Success" in adb("uninstall", RECEIVER), "Disposable receiver uninstall failed")
            except (RuntimeError, subprocess.TimeoutExpired) as error:
                print(f"Could not uninstall disposable QA receiver: {error}", file=sys.stderr, flush=True)
        if reverse is not None:
            try:
                adb("reverse", "--remove", reverse)
            except (RuntimeError, subprocess.TimeoutExpired) as error:
                print(f"Could not remove fixture reverse: {error}", file=sys.stderr, flush=True)
        if server is not None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=5)


if __name__ == "__main__":
    main()
