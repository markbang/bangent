"""Retain diagnostics from disposable QA processes without publishing raw streams."""
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys
import tempfile
from time import monotonic
from urllib.parse import quote, quote_plus

REDACTED = '[REDACTED]'
FIXTURE_LOGIN = dict(email='reading-fixture@example.test', password='round-nine-fixture-only')
FAKE_KEY = 'local-fake-not-a-secret'
SENSITIVE_NAME = re.compile(r'(token|secret|password|passphrase|api_?key|credential|authorization|cookie|_auth)', re.I)
HEADER = re.compile(r'(?im)\b(authorization|(?:set-)?cookie|x-csrf-token|x-api-key):[^\r\n]*')
FIELD = re.compile(r'''(?ix)(["']?(?:[\w.-]*(?:password|passphrase|token|secret|api_?key|credential|authorization|cookie)|_auth)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)''')
URL_AUTH = re.compile(r'(https?://)[^\s/]+:[^\s/@]+@', re.I)


def redact(text, secrets=()):
    values = set()
    for secret in (*FIXTURE_LOGIN.values(), FAKE_KEY, *secrets,
                   *(v for k, v in os.environ.items() if SENSITIVE_NAME.search(k))):
        if secret:
            values.update((secret, quote(secret, safe=''), quote_plus(secret, safe=''),
                           json.dumps(secret)[1:-1], json.dumps(secret, ensure_ascii=False)[1:-1],
                           shlex.quote(secret), repr(secret)[1:-1]))
    for value in sorted(values, key=len, reverse=True):
        text = text.replace(value, REDACTED)
    text = URL_AUTH.sub(r'\1' + REDACTED + '@', text)
    text = HEADER.sub(r'\1: ' + REDACTED, text)
    return FIELD.sub(r'\1' + REDACTED, text)


def save_stream(source, path, secrets=()):
    source.seek(0)
    text = redact(source.read().decode(errors='replace'), secrets)
    path.write_text(text)
    return text


def capture(directory, stage, command):
    directory.mkdir(parents=True, exist_ok=True)
    started = monotonic()
    with (directory / f'{stage}.json').open('x') as status, tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
        try:
            rc = subprocess.run(command, stdout=stdout, stderr=stderr, check=False).returncode
        except OSError as failure:
            stderr.write(f'{type(failure).__name__}: {failure}\n'.encode())
            rc = 127
        # Reserve the status file before starting, so no invocation overwrites prior evidence.
        rc = 128 - rc if rc < 0 else rc
        streams = [('stdout', stdout, sys.stdout), ('stderr', stderr, sys.stderr)]
        for name, raw, console in streams:
            text = save_stream(raw, directory / f'{stage}.{name}.log')
            console.write(text)
            console.flush()
        record = dict(command=redact(shlex.join(command)), exit=rc, elapsedSeconds=round(monotonic() - started, 3))
        print(json.dumps(record), file=status)
    print(f'{stage}: exit={rc} elapsed={record["elapsedSeconds"]}s', flush=True)
    return rc


if __name__ == '__main__':
    raise SystemExit(capture(Path(sys.argv[1]), sys.argv[2], sys.argv[3:]))
