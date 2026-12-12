#!/usr/bin/env python3
"""Observed Android startup and isolated loopback helpers from the public APK diagnostic."""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
from base64 import b64decode
from contextlib import contextmanager
from uuid import uuid4
from xml.etree import ElementTree as ET

SCRIPTS = Path(__file__).resolve().parent
READING = runpy.run_path(str(SCRIPTS / "reading-qa.py"))
APP, MAIN, adb, until = (READING[k] for k in ("APP", "MAIN_ACTIVITY", "adb", "until"))
AVD = "bangent_test_cert_r16"
EMPTY = hashlib.sha256(b"").hexdigest()
PNG = b"\x89PNG\r\n\x1a\n"
DUMPSYS_TIMEOUT = 20
PROBE_ERRORS = (OSError, RuntimeError, subprocess.TimeoutExpired)


class Rejected(RuntimeError):
    pass


def check(test, reason):
    if not test:
        raise Rejected(reason)


def device_base_path(output):
    match = re.fullmatch(r"package:(/data/app/[A-Za-z0-9_/~.=+\-]+/base\.apk)", output)
    return match[1] if match else None


def component_state(component):
    if component is None:
        return "unavailable"
    if component == MAIN:
        return "main-activity"
    return "other-app-activity" if component.startswith(f"{APP}/") else "other-package"


def focused_window(output):
    entries = {value.strip() for value in re.findall(r"(?m)^[ \t]*mCurrentFocus=([^\r\n]*)", output)}
    if len(entries) != 1:
        return "unavailable"
    entry, = entries
    if entry == "null":
        return "no-focus"
    if re.search(r"\b(?:Application Error|Application Not Responding)\b", entry):
        return "system-error-dialog"
    window = re.fullmatch(r"Window\{[0-9a-f]+ u\d+ ([^}]+)\}", entry)
    if not window:
        return "unavailable"
    component = READING["component_name"](window[1])
    return component_state(component) if component else "non-activity-window"


def launch_state(output):
    if output is None:
        return {"amStatus": "command-error", "launchState": "unreported", "reportedActivity": "unavailable"}
    status = re.findall(r"(?m)^Status: ([^\r\n]+)$", output)
    state = re.findall(r"(?m)^LaunchState: (COLD|WARM|HOT|UNKNOWN)$", output)
    activity = re.findall(r"(?m)^Activity: (\S+)$", output)
    component = READING["component_name"](activity[0]) if len(activity) == 1 else None
    return {"amStatus": "ok" if status == ["ok"] else "not-ok" if status else "unreported",
            "launchState": state[0].lower() if len(state) == 1 else "unreported",
            "reportedActivity": component_state(component)}


def probe(*args, timeout=5):
    try:
        return adb(*args, timeout=timeout)
    except PROBE_ERRORS:
        return None


def pid_state(output):
    if output == "":
        return "absent"
    return "live" if output and re.fullmatch(r"[1-9]\d*", output) else "unavailable"


def process_state():
    return pid_state(probe("shell", f'pidof {APP} || test "$?" -eq 1'))


def foreground():
    activity = probe("shell", "dumpsys", "activity", "activities", timeout=DUMPSYS_TIMEOUT)
    window = probe("shell", "dumpsys", "window", timeout=DUMPSYS_TIMEOUT)
    return {"resumedActivity": component_state(READING["foreground_activity"](activity or "")),
            "focusedWindow": focused_window(window or ""), "process": process_state()}


def connect_parts(frame):
    if frame is None:
        return {"title": None, "editFields": None, "matches": None, "appNodes": None, "connectLabel": None}
    title = bool(frame.labeled("Your agent, your server"))
    fields = len(frame.fields())
    return {"title": title, "editFields": fields, "matches": title and fields == 1, "appNodes": len(frame.nodes),
            "connectLabel": bool(frame.labeled("Connect"))}


def result_reason(launch, ui, front):
    if launch["amStatus"] != "ok":
        return "launch-not-confirmed"
    if ui == "probe-error":
        return "connect-probe-error"
    if ui == "timeout-no-frame":
        return "connect-timeout-no-frame"
    if ui == "timeout-no-match":
        return "connect-timeout-no-match"
    if ui != "matched":
        return "connect-not-observed"
    if launch["launchState"] != "cold":
        return "cold-launch-not-confirmed"
    if front["resumedActivity"] != "main-activity":
        return "resumed-main-not-confirmed"
    if front["focusedWindow"] != "main-activity":
        return "focused-main-not-confirmed"
    if front["process"] != "live":
        return "process-not-confirmed"
    return "connect-confirmed"


def redact_png(raw):
    result = subprocess.run([
        "ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-f", "png_pipe", "-i", "pipe:0", "-an",
        "-vf", "crop=iw:trunc(ih*0.86/2)*2:0:trunc(ih*0.07/2)*2,scale=24:48:flags=area,scale=240:480:flags=neighbor",
        "-map_metadata", "-1", "-threads", "1", "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "image2pipe",
        "-c:v", "png", "pipe:1",
    ], input=raw, capture_output=True, timeout=10)
    if result.returncode or not result.stdout.startswith(PNG) or len(result.stdout) > 200_000:
        return None
    return result.stdout


def verify_redaction():
    # A solid 24x48 RGB test image, independent of ADB and the evidence directory.
    sample = b64decode("iVBORw0KGgoAAAANSUhEUgAAABgAAAAwCAIAAACE6i30AAAALElEQVR4nO3MMQ0AAAgDsGlAC1rwLwUTO5v0bmav"
                       "IiKRSCQSiUQikUgkakYPRSy+H+6DM/IAAAAASUVORK5CYII=")
    try:
        redacted = redact_png(sample)
        if redacted and redacted[12:24] == b"IHDR\x00\x00\x00\xf0\x00\x00\x01\xe0":
            return 0
    except PROBE_ERRORS:
        pass
    print("::error::startup-redaction-unavailable", flush=True)
    return 1


def preserve_failure(out):
    try:
        raw = adb("exec-out", "screencap", "-p", binary=True)
        if not raw.startswith(PNG) or len(raw) > 16_000_000:
            return "capture-invalid"
        redacted = redact_png(raw)
        if redacted is None:
            return "redaction-failed"
        (out / "failure.png").write_bytes(redacted)
        return "redacted-pixels-saved"
    except PROBE_ERRORS:
        return "capture-unavailable"


def observe(qa, out, leg, record):
    before = process_state()
    launch = launch_state(None)
    if before != "absent":
        pixels = preserve_failure(out)
        record("launch-observed", leg=leg, reason="not-a-cold-process", processBefore=before, launch=launch,
               end=foreground(), ui="not-run", connectLastFrame=connect_parts(None), validFrames=0,
               titleEverSeen=None, oneFieldEverSeen=None, pixels=pixels)
        return None
    parts = connect_parts(None)
    matched = None
    title_seen = one_field_seen = False
    frames = 0

    def read():
        nonlocal parts, frames, title_seen, one_field_seen
        frame = qa.frame(quiet=True)
        if frame is not None:
            parts = connect_parts(frame)
            title_seen |= parts["title"]
            one_field_seen |= parts["editFields"] == 1
            frames += 1
            if parts["matches"]:
                return frame
        return None

    try:
        launch = launch_state(adb("shell", "am", "start", "-W", "-n", f"{APP}/.MainActivity", timeout=30))
    except subprocess.TimeoutExpired:
        launch["amStatus"] = "command-timeout"
    except (OSError, RuntimeError):
        pass
    ui = "not-run"
    if launch["amStatus"] == "ok":
        try:
            matched = until("fresh Connect screen", read)
            ui = "matched"
        except (ET.ParseError, KeyError, IndexError, ValueError, *PROBE_ERRORS) as exc:
            if type(exc) is RuntimeError and str(exc) == "Timed out: fresh Connect screen":
                ui = "timeout-no-match" if frames else "timeout-no-frame"
            else:
                ui = "probe-error"
    # On failure of the original gate, seal pixels before any further dumpsys or diagnostic work.
    pixels = preserve_failure(out) if ui != "matched" else "not-needed"
    front = foreground()
    reason = result_reason(launch, ui, front)
    if reason != "connect-confirmed" and pixels == "not-needed":
        pixels = preserve_failure(out)
    record("launch-observed", leg=leg, reason=reason, processBefore=before, launch=launch, end=front, ui=ui,
           connectLastFrame=parts, validFrames=frames, titleEverSeen=title_seen if frames else None,
           oneFieldEverSeen=one_field_seen if frames else None, pixels=pixels)
    return matched if reason == "connect-confirmed" else None


def pristine_fixture(state):
    upgrade, reading = state
    history = upgrade["transcript"]
    return (upgrade["phase"] == "retaining" and upgrade["host"] == "host-a" and upgrade["revision"] == "hist-a" and
            upgrade["draftSha256"] == EMPTY and upgrade["draftWrites"] == upgrade["syncedDraftReads"] ==
            upgrade["promptAttempts"] == upgrade["blockedWrites"] == 0 and upgrade["accepted"] is None and
            upgrade["rejection"] is None and history["sessions"] == ["thread", "short"] and history["threadRows"] == 96 and
            history["shortRows"] == 1 and history["added"] == [] and reading["auth"] == {"login": 0, "me": 0} and
            reading["snapshots"] == {"thread": 0, "short": 0})


@contextmanager
def fixture(temp):
    control = uuid4().hex
    reverse = None
    log = temp / "fixture.log"
    # The child sees no workspace or runner credentials, and Bun does not load .env.
    env = {"PATH": os.environ["PATH"], "PORT": "0", "SHARE_QA": "0", "UPGRADE_QA": "1", "UPGRADE_QA_CONTROL": control}
    with log.open("w") as stream, subprocess.Popen(
        ["bun", "--no-env-file", str(SCRIPTS / "reading-fixture.mjs")], stdout=stream, stderr=subprocess.STDOUT,
        env=env, cwd=temp,
    ) as server:
        try:
            def ready():
                check(server.poll() is None, "fixture-exited")
                match = re.search(r" at (http://127\.0\.0\.1:(\d{1,5})) ", log.read_text())
                return match.groups() if match else None
            origin, port = until("isolated synthetic backend started", ready, seconds=10)
            endpoint = f"tcp:{port}"
            adb("reverse", "--no-rebind", endpoint, endpoint)
            reverse = endpoint
            yield origin, control
        finally:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait(timeout=5)
            log.unlink(missing_ok=True)
            if reverse:
                check(probe("reverse", "--remove", reverse) is not None, "reverse-cleanup-failed")


def verified_device(record):
    check(Path("/dev/kvm").is_char_device() and os.access("/dev/kvm", os.R_OK | os.W_OK), "kvm-unavailable")
    rows = adb("devices").splitlines()[1:]
    check(len(rows) == 1 and re.fullmatch(r"emulator-\d+\tdevice", rows[0]), "expected-exclusive-emulator")
    os.environ["ANDROID_SERIAL"] = rows[0].split()[0]
    check(adb("emu", "avd", "name").splitlines() == [AVD, "OK"] and
          adb("shell", "getprop", "ro.build.version.sdk") == "35" and
          adb("shell", "getprop", "ro.product.cpu.abi") == "x86_64" and
          adb("shell", "getprop", "sys.boot_completed") == "1", "unexpected-emulator")
    run = os.environ.get("GITHUB_RUN_ID", "")
    sha = os.environ.get("GITHUB_SHA", "")
    tree = os.environ.get("QA_TREE", "")
    check(re.fullmatch(r"[1-9]\d*", run) and all(re.fullmatch(r"[a-f0-9]{40}", s) for s in (sha, tree)),
          "unverified-run-provenance")
    record("device-verified", api=35, abi="x86_64", avd=AVD, runId=int(run), attempt=1, qaSha=sha, qaTree=tree)
