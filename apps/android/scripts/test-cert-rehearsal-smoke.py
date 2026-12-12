#!/usr/bin/env python3
"""Host-only checks; archive frames and mocked input are never device-pass evidence."""
import argparse
from base64 import b64decode
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from copy import deepcopy
from hashlib import sha256
from http.cookiejar import CookieJar
from io import BytesIO
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener
from uuid import uuid4
from xml.etree import ElementTree as ET

R = runpy.run_path(str(Path(__file__).with_name("test-cert-rehearsal.py")))
UpgradeQa, Frame, STARTUP = (R[name] for name in ("UpgradeQa", "Frame", "STARTUP"))


def rejected(fn, *args, **kwargs):
    try:
        fn(*args, **kwargs)
    except R["ProbeFailure"]:
        return
    raise AssertionError(f"unexpected proof acceptance: {fn.__name__}")


def request(client, origin, path, method="GET", data=None, headers=None, status=200, stream=False):
    req = Request(origin + path, method=method, headers={"Content-Type": "application/json", **(headers or {})},
                  data=json.dumps(data).encode() if data is not None else None)
    try:
        response = client.open(req, timeout=8)
    except HTTPError as exc:
        response = exc
    assert response.status == status, (path, response.status, status)
    if stream:
        return response
    with response:
        return json.load(response)


def fixture_case(directory, case):
    reverse = []

    def adapter(*args, **_):
        reverse.append(args)
        return ""

    env = STARTUP["fixture"].__wrapped__.__globals__
    original, env["adb"] = env["adb"], adapter
    try:
        with STARTUP["fixture"](directory) as (origin, control):
            jar = CookieJar()
            client = build_opener(ProxyHandler({}), HTTPCookieProcessor(jar))
            qa = UpgradeQa(directory, control)
            qa.origin = origin
            base = qa.original = qa.upgrade_state()
            assert STARTUP["pristine_fixture"]((base, qa.http()))
            request(client, origin, "/api/auth/login", "POST",
                    {"email": "reading-fixture@example.test", "password": "round-nine-fixture-only"})
            csrf = next(c.value for c in jar if c.name == "bangent_csrf")
            signed = {"X-CSRF-Token": csrf}
            payload = {"requestId": str(uuid4()), "text": R["DRAFT"]}
            prompt = "/api/sessions/thread/prompt"
            if case == "premature":
                request(client, origin, "/qa/upgrade", "POST", status=404)
                request(client, origin, prompt, "POST", payload, signed, 409)
                state = qa.upgrade_state()
                assert state["promptAttempts"] == 1 and state["rejection"] == "upgrade-not-sealed"
                assert state["transcript"] == base["transcript"]
                return
            if case == "blocked-mutation":
                request(client, origin, "/qa/append", "POST", status=405)
                state = qa.upgrade_state()
                assert state["blockedWrites"] == 1 and state["promptAttempts"] == 0
                rejected(qa.check_retained, state)
                assert state["transcript"] == base["transcript"]
                return
            before = qa.http()
            request(client, origin, "/api/sessions/thread/draft", "PUT", {"draft": R["DRAFT"]}, signed)
            for _ in range(2):
                request(client, origin, "/api/auth/me")
                assert request(client, origin, "/api/sessions/thread?trace=summary")["draft"] == R["DRAFT"]
            assert qa.reopened(before)
            sealed = qa.draft_state()
            assert sealed["syncedDraftReads"] == 2 and sealed["promptAttempts"] == 0
            with request(client, origin, "/api/sessions/thread/events", headers={"Accept": "text/event-stream"}, stream=True) as feed:
                assert feed.readline() == b": fixture ready\n" and feed.readline() == b"\n"
                qa.check_retained(qa.upgrade_state(arm=True), "armed")
                if case in ("csrf-header", "csrf-cookie", "unauthorized"):
                    if case == "csrf-cookie":
                        jar.clear(domain="127.0.0.1", path="/", name="bangent_csrf")
                    if case == "unauthorized":
                        jar.clear(domain="127.0.0.1", path="/", name="bangent_session")
                    request(client, origin, prompt, "POST", payload, {} if case == "csrf-header" else signed,
                            401 if case == "unauthorized" else 403)
                    rejected(qa.check_reply, sealed)
                    assert qa.upgrade_state()["transcript"] == base["transcript"]
                    return
                if case == "parallel-duplicate":
                    def send(_):
                        try:
                            request(client, origin, prompt, "POST", payload, signed)
                            return 200
                        except AssertionError as exc:
                            assert exc.args[0][1] == 409
                            return 409
                    with ThreadPoolExecutor(max_workers=2) as pool:
                        assert sorted(pool.map(send, range(2))) == [200, 409]
                    assert qa.upgrade_state()["transcript"]["threadRows"] == 98
                    rejected(qa.check_reply, sealed)
                    return
                request(client, origin, prompt, "POST", payload, signed)
                assert qa.check_reply(sealed) is None  # App has not acknowledged draft clear yet.
                rows = []
                for _ in range(2):
                    assert feed.readline().startswith(b"id: ")
                    rows.append(json.loads(feed.readline()[6:])["message"])
                    assert feed.readline() == b"\n"
                request(client, origin, "/api/sessions/thread/draft", "PUT", {"draft": ""}, signed)
                reply, state = qa.check_reply(sealed)
                assert rows == [{"role": "user", "content": R["DRAFT"]},
                                {"role": "assistant", "content": [{"type": "text", "text": reply}]}]
                assert qa.http()["auth"]["login"] == 1 and state["transcript"]["shortRows"] == 1
    finally:
        env["adb"] = original
        assert not (directory / "fixture.log").exists()
        assert len(reverse) == 2 and reverse[0][:2] == ("reverse", "--no-rebind")
        assert reverse[-1] == ("reverse", "--remove", reverse[0][-1])


def startup_controls(directory):
    def frame(*nodes):
        root = ET.Element("hierarchy")
        for text, kind in nodes:
            ET.SubElement(root, "node", {"package": R["APP"], "text": text, "class": kind, "content-desc": "",
                                        "bounds": "[10,20][100,200]"})
        return Frame(ET.tostring(root))

    title = ("Your agent, your server", "android.widget.TextView")
    field = ("", "android.widget.EditText")
    fresh = frame(title, field)
    function = STARTUP["observe"]
    env = function.__globals__
    keys = ("adb", "process_state", "foreground", "preserve_failure", "until")
    saved = {k: env[k] for k in keys}
    try:
        for own_frame in (True, False):
            calls = []
            frames = iter([fresh] if own_frame else [frame(title), frame(field)])
            qa = UpgradeQa(directory, "unused")
            qa.frame = lambda **_: next(frames)

            def adb(*args, **_):
                assert args == ("shell", "am", "start", "-W", "-n", f"{R['APP']}/.MainActivity")
                calls.append("launch")
                return f"Status: ok\nLaunchState: COLD\nActivity: {R['APP']}/.MainActivity"

            def ordered(_name, sample):
                for _ in range(1 if own_frame else 2):
                    if value := sample():
                        return value
                raise RuntimeError("Timed out: fresh Connect screen")

            env.update(adb=adb, process_state=lambda: "absent", until=ordered,
                       foreground=lambda: calls.append("foreground") or R["FRONT"],
                       preserve_failure=lambda _: calls.append("seal") or "redacted-pixels-saved")
            records = []
            result = function(qa, directory, "fresh-install", lambda stage, **e: records.append(e))
            proof, = records
            if own_frame:
                assert result is fresh and calls == ["launch", "foreground"] and proof["reason"] == "connect-confirmed"
            else:
                assert result is None and calls == ["launch", "seal", "foreground"]
                assert proof["titleEverSeen"] and proof["oneFieldEverSeen"] and proof["reason"] == "connect-timeout-no-match"
    finally:
        env.update(saved)
    print("startup adapter: one cold command, same-frame title+field or seal before foreground diagnostics")


def send_adapter(directory, frame):
    env = R["ReadingQa"].tap.__globals__
    start = STARTUP["foreground"]
    adb = env["adb"]
    try:
        for case in ("once", "premature-post", "wrong-foreground"):
            qa = UpgradeQa(directory, "unused")
            calls = []
            qa.frame = lambda: frame
            qa.position = lambda _: {87: 154, 88: 426}
            qa.http = lambda: {"threadStreams": 1}
            qa.note = lambda *_a, **_kw: None
            qa.original = {"host": "host-a", "revision": "hist-a", "transcript": {}}

            def state(arm=False):
                return {**qa.original, "phase": "armed", "promptAttempts": int(not arm and case == "premature-post"),
                        "blockedWrites": 0, "accepted": None, "rejection": None, "draftSha256": R["DRAFT_SHA"]}

            qa.upgrade_state = state
            env["adb"] = lambda *args, **_: calls.append(args)
            STARTUP["foreground"] = lambda: R["FRONT"] if case != "wrong-foreground" else {}

            def stop_after_send(_):
                raise RuntimeError("host never sends network traffic from a replayed tap")

            qa.check_reply = stop_after_send
            try:
                qa.continued({}, {87: 154, 88: 426}, {})
            except (RuntimeError, R["ProbeFailure"]):
                pass
            else:
                raise AssertionError("host cannot finish a staged replay")
            assert calls == ([("shell", "input", "tap", "979", "1427")] if case == "once" else [])
    finally:
        env["adb"] = adb
        STARTUP["foreground"] = start
    print("unchanged ReadingQa.tap adapter: one approved Send, none on wrong foreground or premature POST")


def archive_controls(directory, root):
    native = root / "native-repin-kvm"
    control = R["send_control"]
    old = Frame((native / "02-natural-idle-after-steering.xml").read_bytes())
    target, reason = control(old)
    assert target is None and reason == "disabled-control"
    parents = {child: parent for parent in old.root.iter() for child in parent}
    label = next(n for n in old.root.iter("node") if n.attrib is old.labeled("Send"))
    owner = parents[label]
    owner.set("enabled", "true")
    target, reason = control(old)
    assert reason == "ready" and target is owner.attrib
    send_adapter(directory, old)
    field = old.fields()[0]
    left, top, right, bottom = Frame.bounds(field)
    field["bounds"] = f"[{left},{top - 1}][{right},{bottom}]"
    assert control(old) == (None, "invalid-bounds")
    field["bounds"] = f"[{left},{top}][{right},{bottom}]"
    owner.append(deepcopy(label))
    assert control(old) == (None, "send-label-count")

    sample = native / "03-ordinary-next-reply"
    view = Frame(sample.with_suffix(".xml").read_bytes())
    reply = "ack: Native QA next message"
    view.labeled("R16 BA6F0A3BEDFB Steer")["text"] = R["reading"]["ALPHA"]
    region = R["reply_region"](view, reply)
    assert region
    bounds, window, _ = region
    raw = sample.with_suffix(".png").read_bytes()
    reply_png = R["reply_pixels"](raw, bounds, window)
    assert R["png_size"](reply_png) == (bounds[2] - bounds[0], bounds[3] - bounds[1])
    redacted = STARTUP["redact_png"](raw)
    assert R["png_size"](redacted) == (240, 480)
    node = view.labeled(reply)
    node["bounds"] = "[42,80][564,132]"
    assert R["reply_region"](view, reply) is None  # Occluded/clipped under the toolbar.
    node["bounds"] = "[42,967][564,1019]"
    other = view.labeled("Copy message")
    other["bounds"] = node["bounds"]
    assert R["reply_region"](view, reply) is None  # Refuse a crop that could disclose another node.
    other["bounds"] = "[42,210][158,311]"
    assert R["reply_region"](view, reply) == (bounds, window, region[2])
    view.root[0].append(ET.Element("node", dict(node)))
    assert R["reply_region"](Frame(ET.tostring(view.root)), reply) is None
    print("archived API35 Compose: disabled/unique Send, exact 5px allowance, duplicate Send, reply clip/overlay/duplicate, real redaction")


def artifact_controls(directory, provenance):
    out = directory / "evidence"
    out.mkdir()
    (out / "packages.tsv").write_bytes(provenance)
    R["check_artifacts"](out, True)
    terminal, = R["timeline"](out)
    assert terminal["reason"] == "device-script-not-observed" and terminal["notProven"] == list(R["STAGES"])
    for name in ("raw.xml", "old.apk", "fixture.log", "temporary.p12"):
        extra = out / name
        extra.touch()
        rejected(R["check_artifacts"], out)
        extra.unlink()
    rejected(R["emit"], out, "old-login", login="unexpected free text")
    (out / "rehearsal.jsonl").unlink()
    R["emit"](out, "passed", testCertOnly=True)
    rejected(R["check_artifacts"], out)
    (out / "rehearsal.jsonl").unlink()
    R["emit"](out, "send-armed", promptAttempts=0)
    rejected(R["check_artifacts"], out, True)
    (out / "rehearsal.jsonl").unlink()
    R["seal_failure"](out, "device-verified", "unexpected-emulator", "capture-unavailable")
    R["check_artifacts"](out)
    (out / "failure.png").write_bytes(b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ywAAAAASUVORK5CYII="))
    rejected(R["check_artifacts"], out)
    print("evidence gate: missing device, early pass, early arm, foreign text/files/PNG rejected as appropriate")


def install_controls(directory, root, provenance):
    # Real probe entry, ADB adapters, install parsing, stage machine and evidence replay. No real emulator or APK.
    app = R["APP"]
    canary = "PRIVATE_VALUE_NOT_FOR_UPLOAD"
    base = f"/data/app/~~{canary}/{app}-QA==/base.apk"
    send = Frame((root / "signed-send-no-attachment-enabled-only.xml").read_bytes())
    assert R["send_control"](send)[1] == "ready"
    send.fields()[0]["text"] = R["DRAFT"]
    for label, y in ((R["reading"]["ALPHA"], 100), (R["PILL"], 900), ("Saved 87", 210), ("Saved 88", 300)):
        ET.SubElement(send.root[0], "node", {"package": app, "text": label, "class": "android.widget.TextView",
                                           "content-desc": "", "bounds": f"[10,{y}][100,{y + 20}]"})
    send = Frame(ET.tostring(send.root))
    archive_rows = [line.split("\t") for line in provenance.decode().splitlines()]
    data = [b"host-only-600", b"host-only-700"]
    for row, payload in zip(archive_rows[3:], data):
        row[4:6] = [str(len(payload)), sha256(payload).hexdigest()]
    for wrong in ("different", "official"):
        rows = deepcopy(archive_rows)
        if wrong == "different":
            rows[4][6] = "f" * 64
        else:
            rows[3][6] = rows[4][6] = R["OFFICIAL"][2]
        path = directory / "wrong-cert.tsv"
        path.write_text("".join("\t".join(row) + "\n" for row in rows))
        rejected(R["packages"], path)
    print("PASS wrong or official certificate rejected before installation")

    def once(description, read, **_):
        value = read()
        if value is None:
            raise RuntimeError(f"Timed out: {description}")
        return value

    def scenario(temp, case, leg, stage, reason):
        private, out = (temp / f"r16-test-cert-{name}" for name in ("private", "evidence"))
        private.mkdir()
        out.mkdir()
        (private / "packages.tsv").write_text("".join("\t".join(row) + "\n" for row in archive_rows))
        for name, payload in zip(("old", "new"), data):
            (private / f"{name}.apk").write_bytes(payload)
        if case == "host-mismatch":
            (private / ("old.apk" if leg == 1 else "new.apk")).write_bytes(b"wrong")
        calls, launches, taps, cleanup = [], [], [], []
        counters = {"login": 0, "snapshots": 0, "armed": False}
        installed = 0

        def run(argv, *, capture_output, timeout):
            nonlocal installed
            assert argv[0] == "adb" and capture_output
            args = argv[1:]
            calls.append(args)

            def result(stdout="", stderr="", rc=0):
                return subprocess.CompletedProcess(argv, rc, stdout.encode(), stderr.encode())

            if args == ["shell", "am", "get-current-user"]:
                return result("0")
            if args[0] == "install":
                installed += 1
                assert installed <= 2 and timeout == (60 if installed == 1 else 90)
                assert args == (["install", str(private / "old.apk")] if installed == 1 else
                                ["install", "-r", str(private / "new.apk")])
                current = case if installed == leg else "normal"
                if current == "timeout":
                    raise subprocess.TimeoutExpired(canary, 1)
                if current == "unavailable":
                    raise FileNotFoundError(canary)
                stdout = f"Performing Streamed Install\r\nSuccess\r\n{canary}"
                stderr = canary
                if current == "conflict":
                    stderr = f"adb: failed to install {base}: Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: {canary}]"
                if current == "unknown-failure":
                    stdout += f"\nFailure [INSTALL_FAILED_OTHER: {canary}]"
                if current == "empty":
                    stdout = stderr = ""
                if current == "final-success":
                    stdout = "Success"
                return result(stdout, stderr, 7 if current == "nonzero" else 0)
            current = case if installed == leg else "normal"
            row = archive_rows[2 + installed]
            if args == ["shell", "pm", "list", "packages", "--user", "0"]:
                if current == "list-error":
                    return result("", canary)
                present = installed and current not in ("absent", "list-conflict") or current == "preexisting"
                return result("package:android\n" + (f"package:{app}\n" if present else ""))
            if args == ["shell", "pm", "path", "--user", "0", app]:
                if current == "absent":
                    return result(rc=1)
                if current == "path-error":
                    return result(f"package:{base}", canary, 1)
                return result(f"package:{base}\n" * (2 if current == "multiple" else 1))
            if args == ["shell", "toybox", "sha256sum", base]:
                digest = "f" * 64 if current == "hash" else row[5]
                return result(f"{digest}  {base}\n", canary if current == "hash-error" else "")
            if args == ["shell", "toybox", "stat", "-c", "%s", base]:
                return result("81" if current == "size" else row[4])
            if args == ["shell", "dumpsys", "package", app]:
                package = "dev.other.app" if current == "wrong-package" else app
                stamp = "2026-12-12 01:23:46" if current == "timestamp" else "2026-12-12 01:23:45"
                if current == "missing-stamp":
                    stamp = canary
                name = canary if current == "version" else row[2]
                code = "888" if current == "code" else row[3]
                return result(f"Packages:\n  Package [{package}] (abc123):\n    codePath={base}\n"
                              f"    versionCode={code} minSdk=26 targetSdk=36\n    versionName={name}\n"
                              f"    User 0:\n      firstInstallTime={stamp}\n\nDexopt state:\n",
                              canary if current == "dump-error" else "")
            if args == ["shell", "pm", "list", "packages", "-U", "--user", "0", app]:
                if current == "missing-uid":
                    return result(canary)
                return result(f"package:{app} uid:{10500 if current == 'uid' else 10400}")
            if args[:3] == ["shell", "am", "start"]:
                launches.append(installed)
                if current == "cold-failure":
                    return result("Status: timeout\n" + canary)
                return result(f"Status: ok\nLaunchState: COLD\nActivity: {app}/.MainActivity")
            if args[:3] == ["shell", "input", "tap"]:
                assert args[3:] == ["979", "1427"]
                taps.append(installed)
                return result()
            if args == ["exec-out", "screencap", "-p"]:
                return result(canary)
            if args[:3] == ["shell", "rm", "-f"]:
                cleanup.append(("dump", R["timeline"](out)[-1]["stage"]))
            assert args[:3] in (["shell", "input", "swipe"], ["shell", "am", "force-stop"], ["shell", "rm", "-f"]), args
            return result()

        @contextmanager
        def fixture(_):
            try:
                yield "http://127.0.0.1", canary
            finally:
                cleanup.append(("fixture", R["timeline"](out)[-1]["stage"]))

        def http(_):
            return {"auth": {"login": counters["login"], "me": counters["snapshots"]}, "host": "host-a",
                    "revision": "hist-a", "snapshots": {"thread": counters["snapshots"], "short": 0}, "threadStreams": 1}

        def state(request, **_):
            if request.get_method() == "POST":
                assert not counters["armed"] and R["timeline"](out)[-1]["stage"] == "retention-sealed"
                counters["armed"] = True
            reads = counters["snapshots"]
            doc = {"host": "host-a", "revision": "hist-a", "phase": "armed" if counters["armed"] else "retaining",
                   "promptAttempts": int(case == "premature" and counters["armed"]), "blockedWrites": 0,
                   "draftSha256": R["DRAFT_SHA"] if reads else R["EMPTY_SHA"], "draftWrites": int(reads > 0),
                   "syncedDraftReads": max(0, reads - 1), "rejection": None, "accepted": None,
                   "transcript": {"sessions": ["thread", "short"], "threadRows": 96, "shortRows": 1,
                                  "added": [], "savedPrefixSha256": "b" * 64, "shortSha256": "c" * 64}}
            return BytesIO(json.dumps(doc).encode())

        def frame(qa, **_):
            if qa.stage not in ("fresh-launch", "old-cold-launch", "new-cold-launch", "old-login"):
                return send
            labels = ["Chats", R["reading"]["ALPHA"]]
            if qa.stage == "fresh-launch":
                labels = ["Other" if case == "fresh-failure" else "Your agent, your server", "Connect"]
            doc = ET.Element("hierarchy")
            for text in labels + [""]:
                ET.SubElement(doc, "node", {"package": app, "text": text, "content-desc": "", "bounds": "[1,1][5,5]",
                                             "class": "android.widget.TextView" if text else "android.widget.EditText"})
            return Frame(ET.tostring(doc))

        def device(record):
            record("device-verified", api=35, abi="x86_64", avd=STARTUP["AVD"], runId=1, attempt=1,
                   qaSha="a" * 40, qaTree="b" * 40)

        env = {"GITHUB_RUN_ID": "1", "GITHUB_RUN_ATTEMPT": "1", "QA_SHA": "a" * 40, "QA_TREE": "b" * 40,
               "GITHUB_SHA": "a" * 40, "RUNNER_TEMP": str(temp)}
        front = {"foreground": lambda: R["FRONT"], "process_state": lambda: "absent", "until": once}
        with (patch.dict(os.environ, env), patch("subprocess.run", side_effect=run), patch("builtins.print") as printed,
              patch.dict(STARTUP, fixture=fixture, verified_device=device, **front),
              patch.dict(STARTUP["observe"].__globals__, front), patch.dict(R["ReadingQa"].ui.__globals__, until=once),
              patch.dict(UpgradeQa.continued.__globals__, until=once), patch.object(R["reading"]["LOOPBACK"], "open", state),
              patch.object(R["ReadingQa"], "frame", frame), patch.object(UpgradeQa, "http", http),
              patch.object(UpgradeQa, "login_from", lambda *_: counters.update(login=1)),
              patch.object(UpgradeQa, "settings", lambda *_, **kw: None), patch.object(UpgradeQa, "enter_draft", lambda _: None),
              patch.object(UpgradeQa, "open_alpha", lambda _: counters.update(snapshots=counters["snapshots"] + 1)),
              patch.object(UpgradeQa, "tail", lambda *_: send), patch.object(sys, "argv", ["probe", "--seal-build"])):
            assert R["main"]() == 0
            sys.argv.pop()
            assert R["main"]() == 1  # Never manufacture a successful device reply from a replayed Send.
            events = R["timeline"](out)
            terminal = events[-1]
            assert (terminal["stage"], terminal["at"], terminal["reason"]) == ("failed", stage, reason), (case, leg, terminal)
            assert R["main"]() == 1 and events == R["timeline"](out)  # No second entry or resume.
            sys.argv.append("--check-artifacts")
            assert R["main"]() == 0
            raw = (out / "rehearsal.jsonl").read_text()
            assert not any(s in raw + str(printed.call_args_list) for s in (canary, str(private), "/data/app/", "adb install"))
            assert {p.name for p in out.iterdir()} == {"rehearsal.jsonl", "packages.tsv"}
            if stage in ("old-installed", "new-installed"):
                assert not taps and not counters["armed"] and launches == ([] if stage == "old-installed" else [1, 1])
                assert installed == (leg - 1 if case == "host-mismatch" else leg)
                assert terminal["pixels"] == "not-observed" and not any(c[0] == "exec-out" for c in calls)
                if obs := terminal["installation"]:
                    if case in ("absent", "conflict", "unknown-failure", "list-conflict", "nonzero", "hash", "uid", "timestamp"):
                        assert obs["conflict"] is True
                    if case == "absent":
                        assert obs["rc"] == 0 and obs["stdoutSuccessLine"] and not obs["finalStdoutSuccess"]
                    if case == "nonzero":
                        assert obs["rc"] == 7 and obs["sha256"] == archive_rows[2 + leg][5]
                    if case == "conflict":
                        assert obs["reportedFailure"] == "INSTALL_FAILED_UPDATE_INCOMPATIBLE"
            elif stage == "fresh-launch":
                assert launches == [1] and not taps and not counters["login"] and events[-2]["validFrames"] == 1
            elif stage == "new-cold-launch":
                assert launches == [1, 1, 2] and not taps and terminal["cold"]["launch"]["amStatus"] == "not-ok"
            else:
                assert installed == 2 and launches == [1, 1, 2] and taps == ([] if case == "premature" else [2])
                assert terminal["lastPrompt"]["promptAttempts"] == int(case == "premature")
                assert terminal["lastUi"]["draftVisible"] is True
                for event in (e for e in events if e["stage"] in ("old-installed", "new-installed")):
                    obs = event["installation"]
                    assert obs["rc"] == 0 and not obs["conflict"] and obs["sha256"] == event["hostSha256"]
                    if case == "normal":
                        assert obs["stdoutSuccessLine"] and not obs["finalStdoutSuccess"]
                if case == "normal":
                    for target, key, value in (("old-installed", "rc", 7), ("new-installed", "sha256", "d" * 64),
                                               ("old-installed", "reportedFailure", "unclassified-failure"),
                                               ("new-installed", "detail", canary), ("new-installed", "uid", 12345)):
                        mutated = deepcopy(events)
                        next(e for e in mutated if e["stage"] == target)["installation"][key] = value
                        (out / "rehearsal.jsonl").write_text("".join(json.dumps(e) + "\n" for e in mutated))
                        assert R["main"]() == 1
                    (out / "rehearsal.jsonl").write_text(raw)
                    with patch.dict(os.environ, GITHUB_RUN_ATTEMPT="2"):
                        assert R["main"]() == 1
            assert cleanup == [("dump", "failed"), ("fixture", "failed")]
        print(f"PASS mock leg={leg} {case} installs={installed} starts={len(launches)} taps={len(taps)} stop={stage}/{reason}")

    def check_case(*args):
        with TemporaryDirectory(dir=directory) as temp:
            scenario(Path(temp), *args)

    for case in ("normal", "final-success", "empty"):
        check_case(case, 2, "prompt-confirmed", "prompt-or-draft-clear-timeout")
    print("PASS both installation stages including non-final Success, tamper controls, one Send then no simulated reply")
    check_case("preexisting", 0, "old-installed", "prior-install-present")
    check_case("list-error", 0, "old-installed", "preinstall-query-error")
    for leg, stage in ((1, "old-installed"), (2, "new-installed")):
        for case, reason in (("absent", "installed-package-absent"), ("conflict", "install-reported-failure"),
                             ("unknown-failure", "install-reported-failure"), ("nonzero", "install-nonzero"),
                             ("timeout", "install-timeout"), ("unavailable", "install-unavailable"),
                             ("list-error", "package-query-error"), ("list-conflict", "package-query-conflict"),
                             ("path-error", "base-query-error"), ("multiple", "installed-base-not-unique"),
                             ("version", "device-version-mismatch"), ("code", "device-version-mismatch"),
                             ("wrong-package", "wrong-installed-package"), ("dump-error", "device-version-query-error"),
                             ("hash-error", "device-apk-query-error"), ("hash", "device-apk-mismatch"),
                             ("missing-stamp", "missing-first-install-time"), ("missing-uid", "missing-installed-uid"),
                             ("size", "device-apk-mismatch"), ("host-mismatch", "host-apk-mismatch")):
            check_case(case, leg, stage, reason)
    for case in ("uid", "timestamp"):
        check_case(case, 2, "new-installed", "install-identity-changed")
    check_case("fresh-failure", 1, "fresh-launch", "connect-timeout-no-match")
    check_case("cold-failure", 2, "new-cold-launch", "cold-launch-not-confirmed")
    check_case("premature", 2, "send-armed", "premature-prompt-post")
    print("PASS failure diagnostics before cleanup, no install screenshots, raw canary excluded, no resume")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path, help="r16 evidence directory on the host; never written or uploaded")
    args = parser.parse_args()
    R["redaction_selftest"]()
    with TemporaryDirectory(prefix="test-cert-smoke-") as temp:
        directory = Path(temp)
        for case in ("premature", "blocked-mutation", "csrf-header", "csrf-cookie", "unauthorized", "parallel-duplicate", "one-send"):
            fixture_case(directory, case)
        print("live Bun fixture: pristine, blocked pre-seal, cookie and CSRF pair, one exact turn/draft clear, concurrent duplicate")
        provenance = (args.archive / "test-cert-build-host-terminal.log").read_bytes().splitlines(keepends=True)[1:6]
        artifact_controls(directory, b"".join(provenance))
        install_controls(directory, args.archive, b"".join(provenance))
        startup_controls(directory)
        archive_controls(directory, args.archive)


if __name__ == "__main__":
    main()
