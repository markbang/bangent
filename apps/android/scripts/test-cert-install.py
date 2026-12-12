"""Observe one install and its independent, user-0 postconditions. Never retain ADB text."""
import re
import subprocess

APP = "dev.bangent.app"
PACKAGE = rb"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*"
STAMP = r"[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}"
PM_CODES = frozenset({
    "INSTALL_FAILED_ALREADY_EXISTS", "INSTALL_FAILED_UPDATE_INCOMPATIBLE", "INSTALL_FAILED_INVALID_APK",
    "INSTALL_FAILED_INSUFFICIENT_STORAGE", "INSTALL_FAILED_NO_MATCHING_ABIS", "INSTALL_FAILED_OLDER_SDK",
    "INSTALL_FAILED_VERSION_DOWNGRADE", "INSTALL_FAILED_VERIFICATION_FAILURE", "INSTALL_FAILED_TEST_ONLY",
    "INSTALL_PARSE_FAILED_NO_CERTIFICATES", "INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES",
})
REASONS = {
    "install-timeout", "install-unavailable", "install-nonzero", "install-reported-failure", "package-query-error",
    "package-query-conflict", "installed-package-absent", "wrong-installed-package", "device-version-mismatch",
    "device-version-query-error", "installed-base-not-unique", "base-query-error", "device-apk-query-error",
    "device-apk-mismatch", "missing-first-install-time", "missing-installed-uid", "install-identity-changed",
}


def adb(*args, timeout=15):
    try:
        result = subprocess.run(["adb", *args], capture_output=True, timeout=timeout)
        return result.returncode, result.stdout, result.stderr
    except subprocess.TimeoutExpired:
        return "timeout", b"", b""
    except OSError:
        return "unavailable", b"", b""


def read(*args, timeout=15):
    rc, stdout, stderr = adb("shell", *args, timeout=timeout)
    return stdout.strip() if rc == 0 and not stderr.strip() else None


def package_list():
    rows = (read("pm", "list", "packages", "--user", "0") or b"").splitlines()
    if (b"package:android" not in rows or len(set(rows)) != len(rows) or
            any(not re.fullmatch(rb"package:" + PACKAGE, line) for line in rows)):
        return "query-error"
    return "present" if b"package:" + APP.encode() in rows else "absent"


def command(apk, replace):
    args = ["-r"] if replace else []
    rc, stdout, stderr = adb("install", *args, str(apk), timeout=90 if replace else 60)
    if isinstance(rc, str):
        return {"rc": rc, "stdoutSuccessLine": None, "finalStdoutSuccess": None, "reportedFailure": None}
    lines = stdout.strip().splitlines()
    codes = set()
    for line in (*lines, *stderr.splitlines()):
        if re.search(rb"(?i)\b(?:failure\b|failed to install\b|error:|install_(?:parse_)?failed_)", line):
            code = re.search(rb"\b(INSTALL_[A-Z_]+)\b", line)
            name = code[1].decode("ascii") if code else None
            codes.add(name if name in PM_CODES else "unclassified-failure")
    return {"rc": rc, "stdoutSuccessLine": b"Success" in lines, "finalStdoutSuccess": lines[-1:] == [b"Success"],
            "reportedFailure": "multiple-failures" if len(codes) > 1 else next(iter(codes), None)}


def manifest(row):
    dump = read("dumpsys", "package", APP, timeout=20)
    sections = re.findall(rb"(?m)^Packages:\r?\n((?:[ \t]+[^\n]*\n?)+)", dump or b"")
    if len(sections) != 1:
        return "query-error", None
    block = sections[0]
    names = re.findall(rb"(?m)^  Package \[(" + PACKAGE + rb")\] \([^\r\n]+\):\r?$", block)
    if len(names) != 1:
        return "query-error", None
    if names != [APP.encode()]:
        return "wrong-package", None
    codes = re.findall(rb"(?m)^[ \t]+versionCode=([0-9]+)(?:[ \t]|\r?$)", block)
    versions = re.findall(rb"(?m)^[ \t]+versionName=([^\s]+)[ \t]*\r?$", block)
    # API 35 reports firstInstallTime under the user, not necessarily adjacent to versionName.
    stamps = re.findall(rb"(?m)^[ \t]+firstInstallTime=(" + STAMP.encode() + rb")\r?$", dump)
    stamp = stamps[0].decode("ascii") if len(stamps) == 1 else None
    if len(codes) != 1 or len(versions) != 1:
        return "query-error", stamp
    return ("match" if codes == [row[3].encode()] and versions == [row[2].encode()] else "version-mismatch"), stamp


def base_identity():
    rc, stdout, stderr = adb("shell", "pm", "path", "--user", "0", APP)
    if (rc, stdout.strip(), stderr.strip()) == (1, b"", b""):
        return "absent", None, None
    if rc != 0 or stderr.strip() or not stdout.strip():
        return "query-error", None, None
    match = re.fullmatch(rb"package:(/data/app/(?:[A-Za-z0-9_~+=.-]+/)+base\.apk)", stdout.strip())
    if not match or any(segment in (b".", b"..") for segment in match[1].split(b"/")):
        return "non-unique-or-unexpected", None, None
    path = match[1].decode("ascii")
    checksum = read("toybox", "sha256sum", path)
    size = read("toybox", "stat", "-c", "%s", path)
    digest = re.fullmatch(rb"([0-9a-f]{64})[ \t]+" + re.escape(match[1]), checksum or b"")
    return ("unique-base", int(size) if re.fullmatch(rb"[1-9][0-9]{0,9}", size or b"") else None,
            digest[1].decode("ascii") if digest else None)


def device_reason(obs, row, prior):
    listed, base = obs["listed"], obs["base"]
    if listed == "query-error":
        return "package-query-error"
    if base == "query-error":
        return "base-query-error"
    if (listed == "absent") != (base == "absent"):
        return "package-query-conflict"
    if listed == "absent":
        return "installed-package-absent"
    if base != "unique-base":
        return "installed-base-not-unique"
    if obs["manifest"] != "match":
        return {"query-error": "device-version-query-error", "wrong-package": "wrong-installed-package",
                "version-mismatch": "device-version-mismatch"}[obs["manifest"]]
    if obs["bytes"] is None or obs["sha256"] is None:
        return "device-apk-query-error"
    if (obs["bytes"], obs["sha256"]) != (int(row[4]), row[5]):
        return "device-apk-mismatch"
    if obs["uid"] is None:
        return "missing-installed-uid"
    if obs["firstInstallTime"] is None:
        return "missing-first-install-time"
    if prior and (obs["uid"], obs["firstInstallTime"]) != (prior["uid"], prior["firstInstallTime"]):
        return "install-identity-changed"
    return None


def verdict(obs, row, prior):
    reason = device_reason(obs, row, prior)
    rc, failure = obs["rc"], obs["reportedFailure"]
    if rc in ("timeout", "unavailable"):
        return "install-" + rc, False
    # Unknown queries are inconclusive. A concrete disagreement is a separate signal.
    conflict = (bool(failure and (rc == 0 or obs["stdoutSuccessLine"])) or
                (rc != 0 and (obs["stdoutSuccessLine"] or reason is None)) or reason == "package-query-conflict" or
                (rc == 0 and reason in {"installed-package-absent", "wrong-installed-package", "device-version-mismatch",
                                        "device-apk-mismatch", "install-identity-changed", "installed-base-not-unique"}))
    return ("install-nonzero" if rc != 0 else "install-reported-failure" if failure else reason), conflict


def observe(apk, row, prior):
    obs = command(apk, prior is not None)
    listed = package_list()
    base, size, digest = base_identity()
    version = stamp = uid = None
    if not (listed == base == "absent"):
        version, stamp = manifest(row)
        raw = read("pm", "list", "packages", "-U", "--user", "0", APP)
        match = re.fullmatch(rb"package:" + re.escape(APP.encode()) + rb" uid:([1-9][0-9]{0,8})", raw or b"")
        uid = int(match[1]) if match else None
    obs.update(listed=listed, base=base, bytes=size, sha256=digest, manifest=version, uid=uid, firstInstallTime=stamp)
    reason, obs["conflict"] = verdict(obs, row, prior)
    return obs, reason


def valid_shape(obs):
    keys = "rc stdoutSuccessLine finalStdoutSuccess reportedFailure listed base bytes sha256 manifest uid firstInstallTime conflict"
    if not isinstance(obs, dict) or set(obs) != set(keys.split()):
        return False
    rc, any_success, final, failure = (obs[k] for k in keys.split()[:4])
    if rc in ("timeout", "unavailable"):
        if any_success is not None or final is not None or failure is not None:
            return False
    elif not (type(rc) is int and -255 <= rc <= 255 and type(any_success) is type(final) is bool and
              (not final or any_success) and failure in PM_CODES | {None, "unclassified-failure", "multiple-failures"}):
        return False
    listed, base, size, digest, version, uid, stamp = (obs[k] for k in keys.split()[4:-1])
    if (listed not in ("present", "absent", "query-error") or
            base not in ("unique-base", "non-unique-or-unexpected", "absent", "query-error") or
            (base != "unique-base" and (size is not None or digest is not None)) or
            (size is not None and not (type(size) is int and 0 < size < 10**10)) or
            (digest is not None and not re.fullmatch(r"[a-f0-9]{64}", digest)) or
            (uid is not None and not (type(uid) is int and 0 < uid < 10**9)) or
            (stamp is not None and not re.fullmatch(STAMP, stamp))):
        return False
    if listed == base == "absent":
        if version is not None or uid is not None or stamp is not None:
            return False
    elif version not in ("match", "wrong-package", "version-mismatch", "query-error"):
        return False
    return type(obs["conflict"]) is bool


def validate(obs, row, prior, expected_reason):
    if not valid_shape(obs):
        return False
    reason, conflict = verdict(obs, row, prior)
    return reason == expected_reason and obs["conflict"] is conflict
