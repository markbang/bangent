#!/usr/bin/env python3
"""Observe unchanged Bangent on a disposable API 35 emulator; --smoke only exercises HTTP."""
import argparse
from http.client import RemoteDisconnected
from http.cookiejar import CookieJar
import json
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
import time
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener


SCRIPTS = Path(__file__).resolve().parent
# Reuse the same external ADB/UiAutomator path as reading QA, not instrumentation or app internals.
reading = runpy.run_path(str(SCRIPTS / "reading-qa.py"))
adb, until, require = (reading[name] for name in ("adb", "until", "require"))
APP, MAIN_ACTIVITY = (reading[name] for name in ("APP", "MAIN_ACTIVITY"))
EMAIL, PASSWORD = "owner@example.test", "test-owner-password-1"
SCENARIOS = ("running", "completed", "waiting", "lost")
DIALOG = "Review the QA task"


def http(origin, route, body=None, *, post=False, client=None, headers=None):
    client = client or build_opener(ProxyHandler({}))
    encoded = json.dumps(body).encode() if body is not None else None
    with client.open(Request(origin + route, data=encoded, method="POST" if post else "GET",
                             headers=headers or {}), timeout=10) as response:
        return json.load(response)


def events(state, kind, action=None):
    return [e for e in state["events"] if e["kind"] == kind and (action is None or e.get("action") == action)]


def saved(state, role, marker):
    return sum(m["role"] == role and marker in json.dumps(m) for m in state["messages"])


def labeled_action(frame, label):
    labels = [node for node in frame.root.iter("node") if node.get("package") == APP
              and label in (node.get("text"), node.get("content-desc"))]
    if len(labels) != 1:
        return None
    node, = labels
    # Compose can expose a non-clickable description inside the actual clickable touch target.
    action = node if node.get("clickable") == "true" else next((p for p in frame.root.iter("node") if node in p), None)
    if action is None or action.get("package") != APP or action.get("clickable") != "true":
        return None
    if action.get("enabled") not in ("true", "false"):
        return None
    regions = [re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", n.get("bounds", "")) for n in (node, action)]
    if not all(regions):
        return None
    (lx, ly, rx, ry), (ax, ay, bx, by) = [tuple(map(int, region.groups())) for region in regions]
    if not (ax <= lx < rx <= bx and ay <= ly < ry <= by):
        return None
    return action.attrib


def lost_ui(frame, state):
    composer = frame.fields()
    send = labeled_action(frame, "Send")
    return {"sameThread": bool(frame.labeled(state["title"])),
            "resultVisible": bool(frame.labeled("Tool said: QA result lost")),
            "composerVisible": len(composer) == 1,
            "composerEmpty": bool(composer) and all(not field["text"].strip() for field in composer),
            "oldDraftAbsent": all(state["task"] not in field["text"] for field in composer),
            "sendActionFound": send is not None,
            "sendDisabled": send is not None and send["enabled"] == "false"}


def verify_lost(state, frame, same_pid):
    ui = lost_ui(frame, state)
    require(all(ui.values()), f"Lost acknowledgement: result and empty, non-sendable composer must coexist: {ui}")
    require(same_pid and not state["running"], "Lost acknowledgement must settle in the same app process")
    posts = events(state, "post-received", "prompt")
    bodies = events(state, "post-body", "prompt")
    # The app resends a lost acknowledgement with the same request id; the agent answers a repeat from its receipt (ADR 0031).
    require(len(posts) == len(bodies) >= 1 and len({json.dumps(b["body"], sort_keys=True) for b in bodies}) == 1 and
            saved(state, "user", "Task lost") == 1 and saved(state, "assistant", "QA result lost") == 1,
            "Expected every POST to be the same submission, and exactly one accepted, completed task")
    post, body = posts[0], bodies[0]["body"]
    require(body.get("text") == state["task"] and body.get("requestId") in state["promptReceipts"],
            "Pi did not keep the request's exact delivery receipt")
    response = events(state, "api-response", "prompt")
    cut = [event for event in events(state, "cut-started") if event["withheld"] == 1]
    dropped = events(state, "no-response-handoff")
    require(len(response) >= 1 and len(cut) == len(dropped) == 1 and response[0]["status"] == 200 and response[0]["withheld"] and
            response[0]["post"] == dropped[0]["post"] == post["sequence"] < response[0]["sequence"] < cut[0]["sequence"] < dropped[0]["sequence"],
            "Lost acknowledgement was not cut while the accepted response was held")
    return ui


class Fixture:
    def __init__(self, out):
        self.out = out

    def __enter__(self):
        self.log = self.out / "server.jsonl"
        with self.log.open("w") as stream:
            self.proc = subprocess.Popen(["bun", "--no-env-file", str(SCRIPTS / "resume-fixture.mjs")],
                                         stdout=stream, stderr=subprocess.STDOUT)
        try:
            def ready():
                require(self.proc.poll() is None, f"Fixture exited; read {self.log}")
                for line in self.log.read_text().splitlines():
                    if line.startswith('{"control":'):
                        return json.loads(line)
                return None
            info = until("fixture listener and control plane", ready, seconds=25)
            self.control = info["control"]
            self.port = info["port"]
            self.origin = f"http://127.0.0.1:{self.port}"
            return self
        except Exception:
            self.__exit__()
            raise

    def __exit__(self, *_):
        self.proc.terminate()
        try:
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()

    def state(self, scenario=""):
        return http(self.control, "/state/" + scenario)

    def admin(self, action):
        return http(self.control, "/" + action, post=True)

    def await_state(self, scenario, description, condition, seconds=25):
        def read():
            state = self.state(scenario)
            return state if condition(state) else None
        return until(description, read, seconds=seconds)


class Device(reading["ReadingQa"]):
    def __init__(self, fixture, out):
        super().__init__(out)
        self.fixture = fixture
        self.origin = fixture.origin
        self.endpoint = f"tcp:{fixture.port}"
        self.plane_up = True
        self.reverse_mapped = False
        self.network_changed = False

    def session_row(self, frame, title):
        return next((n for n in frame.nodes if n["text"] == title or n["text"].startswith((title + ",", title + "\n"))), None)

    def server_sequence(self):
        history = self.fixture.state()["events"]
        return history[-1]["sequence"] if history else 0

    def setup_evidence(self, stage, frame):
        self.capture(stage, frame)
        self.record(stage, serverSequence=self.server_sequence(), foreground=self.foreground(), pid=self.pid(),
                    chats=bool(frame and frame.labeled("Chats")),
                    visibleRows=[f"Resume {s}" for s in SCENARIOS if frame and self.session_row(frame, f"Resume {s}")])

    def authenticated_list(self, stage, since, auth_path):
        def completed(state):
            responses = [event for event in events(state, "bootstrap-response")
                         if event["sequence"] > since and event["status"] == 200 and not event["stream"]]
            auth_method = "POST" if auth_path == "/api/auth/login" else "GET"
            authenticated = next((event for event in responses
                                  if (event["path"], event["method"]) == (auth_path, auth_method)), None)
            return authenticated and any(event["method"] == "GET" and event["path"] == "/api/sessions"
                                         and event["request"] > authenticated["sequence"] for event in responses)

        self.fixture.await_state("", f"{stage}: {auth_path} and subsequent authenticated list HTTP 200", completed)
        frame = self.ui(f"{stage}: Chats visible after authenticated list", lambda f: f.labeled("Chats"))
        self.setup_evidence(stage, frame)
        return frame

    def login_fixture(self):
        connect = self.ui("fresh Connect screen", lambda f: f.labeled("Your agent, your server") and len(f.fields()) == 1)
        self.setup_evidence("setup-connect", connect)
        self.tap(connect.fields()[0])
        self.type_text(self.origin)
        self.back()
        self.click("Connect")
        login = self.ui("production sign-in", lambda f: f.labeled("Welcome back") and len(f.fields()) == 2)
        self.setup_evidence("setup-sign-in", login)
        self.tap(login.fields()[0])
        self.type_text(EMAIL)
        self.tap(self.ui("password field", lambda f: len(f.fields()) == 2).fields()[1])
        self.type_text(PASSWORD)
        self.back()
        since = self.server_sequence()
        self.record("setup-submit-sign-in", serverSequence=since)
        self.click("Sign in")
        # The app only reaches Chats after successfully saving the login; don't force-stop during persistence.
        self.authenticated_list("setup-authenticated", since, "/api/auth/login")

    @staticmethod
    def setting(name):
        return adb("shell", "settings", "get", "global", name)

    def map_port(self):
        adb("reverse", "--no-rebind", self.endpoint, self.endpoint)
        self.reverse_mapped = True

    def unmap_port(self):
        if self.reverse_mapped:
            adb("reverse", "--remove", self.endpoint)
            self.reverse_mapped = False

    def prepare(self):
        serial, api = adb("get-serialno"), adb("shell", "getprop", "ro.build.version.sdk")
        require(re.fullmatch(r"emulator-\d+", serial) and api == "35", f"Use only a disposable API 35 emulator, not {serial} API {api}")
        self.radios = {key: self.setting(key) for key in ("airplane_mode_on", "wifi_on")}
        require(self.radios["airplane_mode_on"] == "0" and self.radios["wifi_on"] in ("0", "1"),
                f"Emulator must start online with known radio settings; found {self.radios}")
        self.record("device", serial=serial, api=api, model=adb("shell", "getprop", "ro.product.model"),
                    screen=adb("shell", "wm", "size"), density=adb("shell", "wm", "density"), radios=self.radios)
        self.map_port()
        require(adb("shell", "pm", "clear", APP) == "Success", "Could not clear disposable app state; install debug APK first")
        self.unlock()
        self.launch()
        self.login_fixture()

    def record(self, stage, **values):
        event = {"stage": stage, "timeMs": time.time_ns() // 1_000_000, **values}
        with (self.out / "device.jsonl").open("a") as stream:
            stream.write(json.dumps(event, ensure_ascii=False) + "\n")
        print(f"{self.out.name}: {stage}", flush=True)

    @staticmethod
    def default_network():
        dump = adb("shell", "dumpsys", "connectivity")
        match = re.search(r"(?m)^\s*Active default network:\s*(.*?)\s*$", dump)
        require(match, "dumpsys connectivity did not expose Active default network")
        return match[1]

    def offline(self):
        self.network_changed = True
        self.record("airplane-command")
        adb("shell", "cmd", "connectivity", "airplane-mode", "enable")
        adb("shell", "svc", "wifi", "disable")
        network = until("no Android default network", lambda: "none" if self.default_network().lower() == "none" else None, seconds=12)
        cut = self.fixture.admin("cut")
        self.plane_up = False
        self.unmap_port()  # adb reverse is independent of the Android Wi-Fi/cellular radios.
        self.record("offline", defaultNetwork=network, listenerCut=cut, airplane=self.setting("airplane_mode_on"))

    def online(self):
        if self.network_changed:
            adb("shell", "cmd", "connectivity", "airplane-mode", "disable")
            adb("shell", "svc", "wifi", "enable" if self.radios["wifi_on"] == "1" else "disable")

            def connected():
                network = self.default_network()
                return network if network.lower() != "none" else None

            network = until("Android default network restored", connected, seconds=20)
            self.network_changed = False
            self.record("radios-online", defaultNetwork=network, airplane=self.setting("airplane_mode_on"))
        if not self.plane_up:
            self.fixture.admin("restore")
            self.plane_up = True
        if not self.reverse_mapped:
            self.map_port()
            self.record("transport-restored")

    @staticmethod
    def unlock():
        adb("shell", "input", "keyevent", "KEYCODE_WAKEUP")
        adb("shell", "wm", "dismiss-keyguard")

    def leave(self, lock):
        adb("shell", "input", "keyevent", "KEYCODE_SLEEP" if lock else "KEYCODE_HOME")
        if lock:
            def asleep():
                power = adb("shell", "dumpsys", "power")
                match = re.search(r"mWakefulness=(Asleep|Dozing)", power)
                return match[0] if match else None
            self.record("screen-off", power=until("non-interactive display", asleep, seconds=10),
                        keyguard=[line.strip() for line in adb("shell", "dumpsys", "window", "policy").splitlines()
                                  if re.search(r"keyguard|lockscreen", line, re.I)])
        else:
            def other_app():
                foreground = self.foreground()
                return foreground if foreground and foreground != MAIN_ACTIVITY else None
            self.record("background", foreground=until("Home has the foreground", other_app, seconds=10))

    def observe(self, label, scenario):
        self.capture(label)  # PNG first; UIAutomator can wait for idle, so XML is a later sample.
        png_time = time.time_ns() // 1_000_000
        self.record(label + "-png", pngTimeMs=png_time, foreground=self.foreground(), pid=self.pid(),
                    server=self.fixture.state(scenario))
        frame = self.diagnostic_frame()
        if frame is not None:
            (self.out / f"{label}.xml").write_bytes(frame.xml)
        visible = []
        if frame is not None:
            for node in frame.nodes:
                if node["text"] or node["content-desc"]:
                    visible.append({k: node[k] for k in ("text", "content-desc", "bounds", "enabled")})
        self.record(label + "-ui", xml=frame is not None, nodes=visible)
        return frame

    def run_scenario(self, scenario):
        fixture = self.fixture
        self.unlock()
        since = self.server_sequence()
        self.record("setup-reopen-start", serverSequence=since, previousPid=self.pid())
        adb("shell", "am", "force-stop", APP)  # Isolate setups, never force-stop within a journey.
        self.launch()
        frame = self.authenticated_list("setup-reopened", since, "/api/auth/me")
        task = fixture.state(scenario)
        title, prompt = task["title"], task["task"]
        if not self.session_row(frame, title):
            frame = self.ui(f"authenticated Chats: {title} row", lambda f: self.session_row(f, title))
        self.tap(self.session_row(frame, title))
        thread = self.ui(f"{title}: seed history and composer visible", lambda f: f.fields() and f.labeled(title)
                         and any(task["seed"] in n["text"] or task["seed"] in n["content-desc"] for n in f.nodes))
        self.setup_evidence("setup-thread", thread)
        self.tap(thread.fields()[-1])
        # Prevent adb shell, input text, and percent-space handling from interpreting the fixed QA string.
        adb("shell", f"input text '{prompt.replace(' ', '%s')}'")
        self.back()
        self.record("submit-task", sessionId=task["id"], serverSequence=self.server_sequence())
        self.click("Send")

        def started(s):
            if not (s["running"] and saved(s, "user", f"Task {scenario}")):
                return False
            return (bool(s["dialogs"]) if scenario == "waiting"
                    else bool(events(s, "api-response", "prompt")) and s["reachedGate"])

        before = fixture.await_state(scenario, "real Pi owns the live task", started)
        if scenario == "lost":
            require(any(e["status"] == 200 and e["withheld"] for e in events(before, "api-response", "prompt")),
                    "Did not withhold the success before sending HTTP headers")
            # Do not delay the loss by waiting for a UI dump while the POST is outstanding.
            self.record("accepted-not-acknowledged", server=before)
        else:
            self.observe("before-leaving", scenario)
            self.leave(lock=scenario == "completed")
        pid = self.pid()
        self.offline()
        if scenario == "lost":
            self.observe("offline", scenario)
        if scenario in ("completed", "lost"):
            fixture.admin(f"release/{scenario}")
            self.record("finished-offline", server=fixture.await_state(scenario, "result saved while device is offline",
                        lambda s: not s["running"] and saved(s, "assistant", f"QA result {scenario}")))
        else:
            self.record("still-active-offline", server=fixture.state(scenario))
        if scenario == "completed":
            self.unlock()
        if scenario != "lost":
            self.launch()
        self.observe("first-return-offline" if scenario != "lost" else "pre-reconnect", scenario)
        self.online()
        self.observe("first-network-return", scenario)
        # Fixed passive window. Do not tap, scroll, retry or wait for successful content before sampling.
        time.sleep(6)
        frame = self.observe("after-reconnect", scenario)
        final = fixture.state(scenario)
        same_pid = bool(pid and pid == self.pid())
        self.record("reconnected-summary", samePid=same_pid,
                    streamRequests=len(events(final, "stream-request")), promptPosts=len(events(final, "post-received", "prompt")),
                    promptRequestIds=[e["body"].get("requestId") for e in events(final, "post-body", "prompt")],
                    acceptedUserMessages=saved(final, "user", f"Task {scenario}"), running=final["running"],
                    pendingDialogs=[d["id"] for d in final["dialogs"]])
        require(frame is not None, "No settled accessibility dump; inspect screenshots and server trace")
        if scenario == "lost":
            self.record("lost-delivery-gate", **verify_lost(final, frame, same_pid))
        if scenario == "waiting" and frame.labeled(DIALOG) and frame.labeled("Continue"):
            self.record("user-taps-continue")
            self.tap(frame.labeled("Continue"))
            time.sleep(3)
            self.observe("after-continue", scenario)
        if scenario == "running":
            fixture.admin("release/running")


def smoke(fixture):
    from concurrent.futures import ThreadPoolExecutor

    cookies = CookieJar()
    client = build_opener(ProxyHandler({}), HTTPCookieProcessor(cookies))
    headers = {"Content-Type": "application/json", "Origin": fixture.origin}
    auth = http(fixture.origin, "/api/auth/login", {"email": EMAIL, "password": PASSWORD}, post=True,
                client=client, headers=headers)
    require(auth["user"]["email"] == EMAIL, f"Unexpected login: {auth}")
    # Match Android's first-party loopback handling of the server's Secure cookies.
    headers.update({"Cookie": "; ".join(f"{c.name}={c.value}" for c in cookies),
                    "X-CSRF-Token": next(c.value for c in cookies if c.name == "bangent_csrf")})

    restored = http(fixture.origin, "/api/auth/me", client=client, headers=headers)
    require(restored == auth, "The issued cookies did not authenticate the same owner")
    actual = http(fixture.origin, "/api/sessions", client=client, headers=headers)["sessions"]
    setup = fixture.state()
    requests = {event["sequence"]: event for event in events(setup, "bootstrap-request")}
    expected_requests = [("POST", "/api/auth/login"), ("GET", "/api/auth/me"), ("GET", "/api/sessions")]
    responses = events(setup, "bootstrap-response")
    require([(response["method"], response["path"]) for response in responses] == expected_requests and
            all(response["status"] == 200 and not response["stream"] and
                requests[response["request"]]["path"] == response["path"] for response in responses),
            f"Expected paired bootstrap HTTP 200 trace: {responses}")
    print("HTTP smoke: traced login, cookie-authenticated me, and session list (HTTP 200)", flush=True)
    seeds = setup["sessions"]
    require(len(actual) == len(seeds) == len(SCENARIOS) and
            {(row["id"], row["title"]) for row in actual} == {(seed["id"], seed["title"]) for seed in seeds} and
            all(row["hasMessages"] for row in actual), "Expected four distinct seeded sessions on the authenticated production list")
    for seed in seeds:
        state = fixture.state(seed["scenario"])
        non_system = [message["role"] for message in state["messages"]]
        require(non_system == ["user", "assistant"] and saved(state, "user", seed["seed"]) == 1 and
                saved(state, "assistant", seed["seed"]) == 1 and not state["running"] and not state["dialogs"] and
                not events(state, "post-received", "prompt"), f"Invalid pre-device seed state for {seed['title']}: {state}")
    print("HTTP smoke: authenticated production list has four unique seeds, each with one settled turn and no device POST", flush=True)

    def prompt(scenario):
        state = fixture.state(scenario)
        return http(fixture.origin, f"/api/sessions/{state['id']}/prompt", {"text": state["task"], "requestId": "smoke-" + scenario},
                    post=True, client=client, headers=headers)

    for scenario in ("running", "completed"):
        require(prompt(scenario)["disposition"] == "started", "Prompt was not accepted by production API")
        fixture.await_state(scenario, "Pi reached the controlled tool", lambda s: s["running"] and s["reachedGate"])
        fixture.admin(f"release/{scenario}")
        fixture.await_state(scenario, "persisted Pi completion", lambda s: not s["running"] and saved(s, "assistant", f"QA result {scenario}"))
    print("HTTP smoke: running and completed real Pi session transitions", flush=True)

    def next_record(stream, kind):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            line = stream.readline()
            if not line:
                break
            if line.startswith(b"data: ") and (record := json.loads(line[6:]))["type"] == kind:
                return record
        raise RuntimeError(f"Pi stream did not deliver {kind}")

    starting = fixture.state("waiting")
    pending = Request(f"{fixture.origin}/api/sessions/{starting['id']}/events?trace=summary&compact=1",
                      headers={**headers, "Accept": "text/event-stream", "Last-Event-ID": starting["cursor"]})
    with client.open(pending, timeout=10) as stream:
        require(prompt("waiting")["disposition"] == "started", "Confirmation prompt was not taken")
        dialog = next_record(stream, "extension_ui_request")
        require((dialog["method"], dialog["title"]) == ("confirm", DIALOG), dialog)
        waiting = fixture.state("waiting")
        require(waiting["dialogs"] == [dialog], "Pending dialog was not present in the actual snapshot")
        accepted = http(fixture.origin, f"/api/sessions/{waiting['id']}/ui/{dialog['id']}", {"confirmed": True},
                        post=True, client=client, headers=headers)
        require(accepted == {"ok": True}, accepted)
        require(next_record(stream, "bangent_ui_closed")["id"] == dialog["id"], "Wrong dialog ID closed")
    fixture.await_state("waiting", "confirmed saved reply", lambda s: not s["dialogs"] and saved(s, "assistant", "QA confirmation accepted"))
    print("HTTP smoke: real Pi confirm in SSE and snapshot, answer route and SSE closure", flush=True)

    def unanswered():
        try:
            prompt("lost")
        except (RemoteDisconnected, ConnectionResetError) as err:
            return str(err)
        raise RuntimeError("Lost prompt unexpectedly received HTTP status/response")

    with ThreadPoolExecutor(max_workers=1) as pool:
        post = pool.submit(unanswered)
        held = fixture.await_state("lost", "200 held before response headers",
                                   lambda s: any(e["status"] == 200 and e["withheld"] for e in events(s, "api-response", "prompt")))
        require(not post.done() and len(events(held, "post-received", "prompt")) == 1, "POST must still be waiting for headers")
        fixture.admin("cut")
        print(f"HTTP smoke: client got no response ({post.result(timeout=5)})", flush=True)
        fixture.admin("release/lost")
        fixture.admin("restore")
        done = fixture.await_state("lost", "accepted task settled after loss", lambda s: not s["running"] and saved(s, "assistant", "QA result lost"))
        require(saved(done, "user", "Task lost") == 1 and len(events(done, "post-received", "prompt")) == 1, done)
    print("HTTP smoke: one received POST, one saved user turn after drop/reconnect", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, nargs="?")
    parser.add_argument("--smoke", action="store_true")
    parser.add_argument("--scenario", choices=SCENARIOS, action="append", help="Run only these journeys (default: all)")
    args = parser.parse_args()
    if args.smoke:
        with tempfile.TemporaryDirectory(prefix="bangent-resume-smoke-") as tmp:
            log = Path(tmp) / "server.jsonl"
            try:
                with Fixture(log.parent) as fixture:
                    smoke(fixture)
            except Exception:
                if log.exists():
                    print(log.read_text(), flush=True)
                raise
        return 0
    if args.out is None:
        parser.error("out is required for device QA")

    args.out.mkdir(parents=True, exist_ok=True)
    status = {}
    # Clear/reset device and Pi state once; individual journeys use independent sessions and catch failures.
    with Fixture(args.out) as fixture:
        device = Device(fixture, args.out)
        try:
            try:
                device.prepare()
            except Exception as err:
                device.record("setup-error", error=str(err))
                (args.out / "status.json").write_text(json.dumps({"setup": f"probe error: {err}"}, indent=2) + "\n")
                if device.reverse_mapped:
                    try:
                        device.setup_evidence("setup-failure", device.diagnostic_frame())
                    except Exception as capture_error:
                        device.record("setup-failure-capture-error", error=str(capture_error))
                raise
            for scenario in args.scenario or SCENARIOS:
                device.out = args.out / scenario
                device.out.mkdir(exist_ok=True)
                try:
                    device.run_scenario(scenario)
                    status[scenario] = "observed"
                except Exception as err:
                    status[scenario] = f"probe error: {err}"
                    device.record("probe-error", error=str(err))
                    try:
                        device.observe("failure", scenario)
                    except Exception as capture_error:
                        device.record("failure-capture-error", error=str(capture_error))
                finally:
                    try:
                        device.online()
                        device.unlock()
                    except Exception as recovery_error:
                        device.record("recovery-error", error=str(recovery_error))
                        status[scenario] = f"probe error during recovery: {recovery_error}"
                    (args.out / "status.json").write_text(json.dumps(status, indent=2) + "\n")
        finally:
            if device.reverse_mapped:
                device.unmap_port()
    return 0 if all(value == "observed" for value in status.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
