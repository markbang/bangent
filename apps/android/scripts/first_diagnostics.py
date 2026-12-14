"""Retain diagnostics from disposable QA processes without publishing raw streams."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shlex
import struct
import subprocess
import sys
import tempfile
from xml.etree import ElementTree as ET
import zlib
from time import monotonic
from urllib.parse import quote, quote_plus

REDACTED = '[REDACTED]'
FIXTURE_LOGIN = dict(email='reading-fixture@example.test', password='round-nine-fixture-only')
FAKE_KEY = 'local-fake-not-a-secret'
SENSITIVE_NAME = re.compile(r'(token|secret|password|passphrase|api_?key|credential|authorization|cookie|_auth)', re.I)
HEADER = re.compile(r'(?im)\b(authorization|(?:set-)?cookie|x-csrf-token|x-api-key):[^\r\n]*')
FIELD = re.compile(r'''(?ix)(["']?(?:[\w.-]*(?:password|passphrase|token|secret|api_?key|credential|authorization|cookie)|_auth)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)''')
URL_AUTH = re.compile(r'(https?://)[^\s/]+:[^\s/@]+@', re.I)


CONNECT = {
    'en': ('Your agent, your server', 'Point Bangent at the instance you run. Nothing leaves your network.',
           'Instance URL', 'Connect'),
    'zh': ('你的智能体，你的服务器', '填写你自建的实例地址。数据不会离开你的网络。', '实例地址', '连接'),
}
HINT = 'http://192.168.1.20:3000'
EDIT = 'android.widget.EditText'
VIEW_CLASSES = {EDIT, 'android.widget.FrameLayout', 'android.widget.LinearLayout', 'android.view.View',
                'androidx.compose.ui.platform.ComposeView', 'android.widget.ScrollView',
                'android.widget.TextView', 'android.widget.Button'}
FLAGS = {'checkable', 'checked', 'clickable', 'enabled', 'focusable', 'focused', 'scrollable',
         'long-clickable', 'selected', 'NAF'}


BOUNDS = re.compile(r'\[([0-9]{1,4}),([0-9]{1,4})\]\[([0-9]{1,4}),([0-9]{1,4})\]')


def rectangle(node):
    m = BOUNDS.fullmatch(node.get('bounds', ''))
    if m:
        x, y, r, b = map(int, m.groups())
        if x < r <= 1080 and y < b <= 2400:
            return x, y, r, b
    return None


def actionable(node):
    return (node.get('enabled') == node.get('clickable') == 'true' and rectangle(node) is not None
            and (node.get('class') != EDIT or node.get('focusable') == 'true'))


def button_for(root, label):
    labels = [n for n in root.iter('node') if n.get('text') == label]
    if len(labels) != 1 or not rectangle(labels[0]):
        return None
    target = labels[0]
    if target.get('class') == 'android.widget.Button':
        return target
    return next((n for n in root.iter('node') if target in n and n.get('class') == 'android.view.View'
                 and (n.get('clickable') == 'true' or n.find("node[@class='android.widget.Button']") is not None)), None)


def connect_page(root, origin, filled):
    """Only a closed UIAutomator vocabulary can cross the pre-credential evidence boundary."""
    nodes = list(root.iter('node'))
    fields = [n for n in nodes if n.get('class') == EDIT]
    texts = [n.get('text') for n in nodes]
    langs = [lang for lang, labels in CONNECT.items() if labels[0] in texts]
    lang = langs[0] if len(langs) == 1 else None
    details = dict(language=lang, fields=len(fields), reason='unsafe-content')
    blocked = details, None, None, None
    if (root.tag != 'hierarchy' or root.attrib != {'rotation': '0'} or len(nodes) > 64 or len(fields) > 1
            or any(n.tag != 'node' or n.get('package') != 'dev.bangent.app' for n in list(root.iter())[1:])):
        return blocked
    if not lang:
        details['reason'] = 'controls-incomplete'
        return blocked
    labels = CONNECT[lang]
    if not re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}', origin) or int(origin.rsplit(':', 1)[1]) > 65535:
        return blocked
    for n in nodes:
        if (n.get('class') not in VIEW_CLASSES or n.get('password') != 'false' or n.get('content-desc') != ''
                or n.get('resource-id') not in ('', 'android:id/content') or not BOUNDS.fullmatch(n.get('bounds', ''))
                or not re.fullmatch('[0-9]{1,2}', n.get('index', ''))
                or set(n.attrib) - FLAGS - {'package', 'class', 'text', 'resource-id', 'index', 'bounds', 'content-desc', 'password'}
                or any(n.get(k) not in ('true', 'false') for k in FLAGS.intersection(n.attrib))):
            return blocked
        permitted = ('', origin) if n.get('class') == EDIT and filled else ('',)
        if n.get('class') == 'android.widget.TextView':
            permitted = (*labels, HINT, '')
        if n.get('text') not in permitted:
            return blocked
    if any(n.text or n.tail for n in root.iter()):
        return blocked
    safe = ET.tostring(root, encoding='utf-8')
    button = button_for(root, labels[-1])
    field = fields[0] if fields else None
    details.update(reason='controls-incomplete', address='absent' if field is None else 'entered' if field.get('text') else 'empty',
                   fieldInteractive=field is not None and actionable(field),
                   buttonEnabled=None if button is None else button.get('enabled') == 'true',
                   buttonInteractive=button is not None and actionable(button))
    if button is not None and not rectangle(button):
        details['reason'] = 'controls-clipped'
        return details, safe, field, None
    scroll = next((n for n in nodes if n.get('class') == 'android.widget.ScrollView' and field in n and button in n), None)
    if field is None or button is None or scroll is None or any(texts.count(text) != 1 for text in labels):
        return details, safe, field, button
    heading = [next(n for n in nodes if n.get('text') == label) for label in labels[:-1]]
    if any(not rectangle(n) for n in (scroll, field, *heading)):
        details['reason'] = 'controls-clipped'
        return details, safe, field, button
    x, y, r, b = rectangle(scroll)
    left, top, right, bottom = rectangle(field)
    bx, by, br, bb = rectangle(button)
    lx, ly, lr, lb = rectangle(next(n for n in nodes if n.get('text') == labels[-1]))
    if not (x <= left < right <= r and x <= bx <= lx < lr <= br <= r and y <= top < bottom <= by <= ly < lb <= bb <= b
            and all(n in scroll and y <= rectangle(n)[1] < rectangle(n)[3] <= top for n in heading)):
        details['reason'] = 'controls-clipped'
    elif (scroll.get('enabled') != 'true' or not details['fieldInteractive'] or button.get('enabled') != ('true' if filled else 'false')
          or (filled and not actionable(button))):
        details['reason'] = 'not-interactive'
    elif field.get('text') != (origin if filled else '') or (filled and HINT in texts):
        details['reason'] = 'address-not-settled'
    else:
        details['reason'] = 'ready'
    return details, safe, field, button


# Reviewed static, non-input RGBA regions of API 35 pilot 49233849038 frame 00.
# Every retained pixel must match independently of the accessibility tree.
MARK = '66dd09fd02a72d81a427499b353fd5f840af031f5e5a3ed7d89935c66b6cf79b'
CONNECT_HEADER = '6fcdfbf81594aba685bffb8eaec8b0a77e32e9c300f6cae9c37a85b1273542ab'
CTA = '1bd33cd55d4b42de5b6abdcccb9a0124daf8e9103fca243d93520d59871b660a'
STRIDE, HEIGHT = 1080 * 4, 1200


def masked_pixels(pixels, button):
    safe = bytearray(STRIDE * HEIGHT)

    def copy_if(x, y, right, bottom, approved):
        spans = [(i * STRIDE + x * 4, i * STRIDE + right * 4) for i in range(y, bottom)]
        data = b''.join(pixels[a:b] for a, b in spans)
        if not approved(data):
            return False
        for a, b in spans:
            safe[a:b] = pixels[a:b]
        return True

    if not copy_if(63, 240, 1017, 753, lambda p: sha256(p).hexdigest() == CONNECT_HEADER):
        if not copy_if(63, 240, 1017, 375, lambda p: sha256(p).hexdigest() == MARK):
            return None
    if button is not None:
        x, y, r, b = rectangle(button)
        if b > HEIGHT or y < 753 or b - y < 60 or r - x < 600:
            return None
        if (button.get('enabled') == 'true' and (x, y, r, b) == (63, 926, 1017, 1052)
                and copy_if(x, y, r, b, lambda p: sha256(p).hexdigest() == CTA)):
            return safe
        color = b'\x20\x20\x20\xff' if button.get('enabled') == 'true' else b'\xf0\xf0\xf0\xff'
        for edge in (x + 40, r - 240):
            if not copy_if(edge, y + 24, edge + 200, b - 24, lambda p: p == color * (len(p) // 4)):
                return None
    return safe


def chunk(kind, data):
    return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))


PREFIX = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!2I5B', 1080, HEIGHT, 8, 6, 0, 0, 0))
END = chunk(b'IEND', b'')


def connect_png(raw, button):
    # API 35 screencap without -p: width, height, RGBA_8888, dataspace, then packed rows.
    if len(raw) != STRIDE * 2400 + 16 or struct.unpack_from('<3I', raw) != (1080, 2400, 1):
        return None
    safe = masked_pixels(memoryview(raw)[16:], button)
    if safe is None:
        return None
    rows = b''.join(b'\0' + safe[i:i + STRIDE] for i in range(0, len(safe), STRIDE))
    return PREFIX + chunk(b'IDAT', zlib.compress(rows)) + END


def valid_connect_png(png, button):
    if not png or not png.startswith(PREFIX) or not png.endswith(END) or len(png) > 512000:
        return False
    body = png[len(PREFIX):-len(END)]
    data = body[8:-4]
    if body != chunk(b'IDAT', data):
        return False
    limit = (STRIDE + 1) * HEIGHT
    decoder = zlib.decompressobj()
    try:
        rows = decoder.decompress(data, limit + 1)
    except zlib.error:
        return False
    if len(rows) != limit or not decoder.eof or decoder.unused_data or any(rows[::STRIDE + 1]):
        return False
    pixels = b''.join(rows[i+1:i+1+STRIDE] for i in range(0, limit, STRIDE + 1))
    return masked_pixels(pixels, button) == pixels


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
