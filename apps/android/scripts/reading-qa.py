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
SHARE_OPENED = "Share sheet opened."
EXPORT_LIMIT = "History exceeds the export limit."
ALPHA, BETA = "Reading Alpha", "Reading Beta"
PILL = "Scroll to bottom"
EARLIER, GAP = "Load earlier messages", "Load missing messages"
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


class Frame:
    def __init__(self, xml):
        self.xml = xml
        self.all_nodes = [node.attrib for node in ET.fromstring(xml).iter("node")]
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

    def record(self, stage, **values):
        print(f"{stage}: {json.dumps(values, ensure_ascii=False)}", flush=True)
        self.timeline[stage] = values
        (self.out / "reading-evidence.json").write_text(json.dumps(self.timeline, indent=2, ensure_ascii=False) + "\n")

    def http(self, route="state", post=False):
        with LOOPBACK.open(Request(f"{self.origin}/qa/{route}", method="POST" if post else "GET"), timeout=5) as response:
            return json.load(response)

    def frame(self):
        # Never reuse a prior dump after a transient UiAutomation error.
        result = adb("shell", f"rm -f {DUMP}; uiautomator dump {DUMP}", timeout=20)
        if "dumped to" not in result:
            print(f"UI dump did not settle: {result}", flush=True)
            return None
        self.last_frame = Frame(adb("exec-out", "cat", DUMP, binary=True))
        return self.last_frame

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

    def reach_earlier(self, first):
        for drag in range(11):
            frame = self.ui("Alpha thread", lambda f: f.labeled(COMPOSER) and f.labeled("Back"))
            if frame.labeled(EARLIER) and frame.row(first):
                return frame
            if drag < 10:
                self.swipe(frame, 0.15, 0.85)
        raise RuntimeError(f"Did not reach {EARLIER} and Saved {first} after ten bounded drags")

    def history(self, *ends):
        requests = self.http()["requests"]
        expected = [{"id": "thread", "before": f"hist-a:{end}", "epoch": "hist-a", "trace": "summary"} for end in ends]
        require(requests == expected, f"Expected only these versioned reads {expected}, got {requests}")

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
        self.click("Connect")
        login = self.ui("Login screen with two fields", lambda f: f.labeled("Welcome back") and len(f.fields()) == 2)
        self.tap(login.fields()[0])
        self.type_text("reading-fixture@example.test")
        password = self.ui("both login fields", lambda f: len(f.fields()) == 2).fields()[1]
        self.tap(password)
        self.type_text("round-nine-fixture-only")
        self.back()
        self.click("Sign in")

    @staticmethod
    def resumed(package, activity):
        output = adb("shell", "dumpsys", "activity", "activities")
        for line in output.splitlines():
            if "topResumedActivity" not in line and "mResumedActivity" not in line:
                continue
            component = re.search(r"\bu\d+ ([\w.]+)/([\w.]+)\s", line)
            if component and re.fullmatch(package, component[1]) and component[2].split(".")[-1] == activity:
                return f"{component[1]}/{component[2]}"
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

    def system_chooser(self):
        return self.resumed(r"android|com\.(?:google\.)?android\.intentresolver", "ChooserActivity")

    def chooser(self):
        def target(frame):
            return next((node for node in frame.all_nodes if node["package"] != APP and
                         RECEIVER_LABEL in (node["text"], node["content-desc"])), None)

        frame = self.ui("Android system chooser with the QA receiver", lambda f: target(f) and self.system_chooser())
        component = self.system_chooser()
        require(component, "System chooser lost focus before selection")
        return component, target(frame)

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
        app_uid, receiver_uid = self.uid(APP), self.uid(RECEIVER)
        require(app_uid != receiver_uid, "Share receiver must be a different Linux UID")
        starts_before, reports_before = self.receiver_log()
        compact = [None] + [f"host-a:{end}" for end in (72, 48, 30, 24, 18, 12, 6)]

        initial = self.http()
        require(initial["exportReads"] == [], "Compact export reads were recorded before requesting Share Markdown")
        self.request_share()
        component, target = self.chooser()
        self.capture("share-chooser")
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
        component, _ = self.chooser()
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
            require(not self.system_chooser() and not frame.labeled(SHARE_OPENED), "Oversized read opened a chooser or reported success")
            return frame.labeled(EXPORT_LIMIT) and self.resumed(re.escape(APP), "MainActivity")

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
                        scrollToBottom=bool(frame.labeled(PILL)), gap=bool(frame.labeled(GAP)), visibleRows=visible,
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

        self.tap(self.reach_earlier(72).labeled(EARLIER))
        until("explicit earlier page was requested", lambda: True if len(self.http()["requests"]) >= 2 else None)
        self.history(3, 72)
        self.swipe(self.reach_earlier(48), 0.63, 0.37)
        old = self.mark("old-before", range(48, 67))
        self.click("Back")
        self.open_alpha()
        self.same_view("old-after", old, capture=True)
        self.history(3, 72, old[0] + 5)
        self.ui("manual boundary between restored window and live messages", lambda f: f.labeled(GAP))
        self.history(3, 72, old[0] + 5)
        self.record("old-window", fixture=self.http())
        reading_requests = self.http()["requests"]
        if self.share:
            reading_requests += self.same_version_resets(old)

        thread = self.ui("thread before following the tail", lambda f: f.labeled(COMPOSER) and f.labeled(ALPHA))
        if thread.labeled(PILL):
            self.tap(thread.labeled(PILL))
        self.tail(95)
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
