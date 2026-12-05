#!/usr/bin/env python3
"""Host side of API 35 reading QA; no instrumentation owns the app process."""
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
        self.nodes = [node.attrib for node in ET.fromstring(xml).iter("node") if node.get("package") == APP]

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
    def __init__(self, out):
        self.out = out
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
        self.back()
        self.ui("search remains open after returning from match", lambda f: f.labeled("Close search") and not f.labeled("Saved history"))
        self.back()
        self.ui("closed search", lambda f: not f.labeled("Close search") and f.labeled(PILL))
        self.same_view("search-return", mark)
        self.history(3)
        self.click("Back")
        self.open_alpha()
        self.same_view("search-reopen", mark)
        self.history(3)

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

        self.click(PILL)
        self.tail(95)
        pre_append = until("Alpha listening to host SSE", self.active_stream)
        first = self.http("append", post=True)
        self.tail(first["text"])
        second = self.http("append", post=True)
        followed = self.tail(second["text"])
        self.capture("sse-tail", followed)
        appended = self.http()
        require([item["cursor"] for item in appended["delivered"]] == [first["cursor"], second["cursor"]] and all(item["listeners"] > 0 for item in appended["delivered"]), "Append events were not delivered over thread SSE")
        require(appended["snapshots"] == pre_append["snapshots"], "Live rows were loaded by a snapshot instead of followed over SSE")
        self.record("tail-followed", first=first, second=second, fixture=appended)
        self.history(3, 72, old[0] + 5)

        self.swipe(followed, 0.19, 0.61)
        self.mark("expired-before", range(74, 93))
        rotated = self.http("revision", post=True)
        frame = self.tail(second["text"])
        until("expired bookmark was cleared", lambda: True if self.bookmark() is None else None)
        self.capture("expired-after", frame)
        final = self.http()
        require(rotated["revision"] != appended["revision"] and rotated["host"] == appended["host"] and final["snapshots"]["thread"] > appended["snapshots"]["thread"], "Expected a fresh snapshot of the changed revision on the same host")
        self.history(3, 72, old[0] + 5)
        self.record("expired-returned-to-tail", version=rotated, fixture=final)

    def active_stream(self):
        state = self.http()
        return state if state["threadStreams"] > 0 else None


def main():
    out = Path(sys.argv[1]) / "reading"
    out.mkdir(parents=True, exist_ok=True)
    qa = ReadingQa(out)
    reverse = None
    fixture = Path(__file__).with_name("reading-fixture.mjs")
    server = None
    verified_emulator = False
    try:
        serial = adb("get-serialno")
        api = adb("shell", "getprop", "ro.build.version.sdk")
        require(re.fullmatch(r"emulator-\d+", serial) and api == "35", f"Reading QA resets only an isolated API 35 emulator (got {serial}, API {api})")
        verified_emulator = True
        with (out / "fixture.log").open("w") as stream:
            server = subprocess.Popen(["bun", str(fixture)], stdout=stream, stderr=subprocess.STDOUT, env={**os.environ, "PORT": "0"})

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
            for name, capture in (
                ("failed-fixture.json", lambda: json.dumps(qa.http(), indent=2)),
                ("logcat-reading.txt", lambda: adb("logcat", "-d", "-v", "threadtime")),
            ):
                try:
                    (out / name).write_text(capture() + "\n")
                except Exception as error:
                    print(f"Could not capture {name}: {error}", file=sys.stderr, flush=True)
            try:
                qa.capture("failed-screen", qa.last_frame)
            except Exception as error:
                print(f"Could not capture failed screen: {error}", file=sys.stderr, flush=True)
        raise
    finally:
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
