"""Deterministic host regressions. Every device observation here is synthetic."""
from contextlib import closing, contextmanager, ExitStack, nullcontext
from copy import deepcopy
from hashlib import sha256
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import re
import socket
import sqlite3
import subprocess
import sys
import tempfile
from threading import current_thread, enumerate as threads, Event
from unittest.mock import patch
from urllib.parse import quote
from uuid import uuid4
from xml.etree import ElementTree as ET
import zlib
import struct

import first_diagnostics as diag
import first_check as checker
from first_check import (FIRST, OTHER, FRESH, FINAL, FRAMES, LATE_FRAMES, MAIN, PINS, create_consumption,
                         digest, evaluate_case, evaluate_selection)


def require(condition, label):
    if not condition:
        raise AssertionError(label)


def sequence(events):
    for index, event in enumerate(events):
        event.update(seq=index, ms=index * 10)
    return events


def write_json(directory, name, payload):
    raw = json.dumps(payload).encode()
    (directory / name).write_bytes(raw)
    return dict(filename=name, sha256=sha256(raw).hexdigest())


def png():
    def chunk(kind, data):
        return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!2I5B', 1, 1, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(b'\0\0\0\0')) + chunk(b'IEND', b''))


def frame(directory, name, texts=(), draft='', rows=()):
    root = ET.Element('hierarchy')
    for text in texts:
        ET.SubElement(root, 'node', package='dev.bangent.app', text=text,
                      attrib={'class': 'android.widget.TextView', 'content-desc': ''})
    for title in rows:
        row = ET.SubElement(root, 'node', package='dev.bangent.app', clickable='true', enabled='true', bounds='[0,0][10,10]')
        ET.SubElement(row, 'node', package='dev.bangent.app', text=title, clickable='false')
    ET.SubElement(root, 'node', package='dev.bangent.app', text=draft,
                  attrib={'class': 'android.widget.EditText', 'content-desc': ''})
    raw, pixels = ET.tostring(root), png()
    (directory / (name + '.xml')).write_bytes(raw)
    (directory / (name + '.png')).write_bytes(pixels)
    return dict(event='frame', name=name, filename=name + '.png', sha256=sha256(pixels).hexdigest(),
                xml=name + '.xml', xmlSha256=sha256(raw).hexdigest(), foreground='app', keyboard=False, activity=MAIN)


UNTRUSTED = 'UnrecognizedStartupContent'


def mock_stack(ime=False, mode='success', language='en'):
    """Synthetic API 35 dump fragments. Names are deliberately unfit for retention."""
    full = '[0,0][1080,2400]'
    bar = '[0,0][1080,128]'
    hit = '[63,530][1017,889]'
    top = hit if mode in ('overlay', 'visual-only') else bar
    app = 'f47 ' + MAIN
    focus = 'a2 ' + UNTRUSTED if mode == 'dialog' else app
    locales = 'zh_CN_#Hans,en_US' if language == 'zh' else 'en_US,zh_CN_#Hans'
    if mode == 'conflict':
        locales = 'en_US'
    windows = [('a2 ' + UNTRUSTED, 'STATUS_BAR', top, 1000, 1000),
               ('bb ' + MAIN, 'BASE_APPLICATION', full, 5678, 10111)]
    if ime:
        windows.insert(1, ('a3 ' + UNTRUSTED, 'INPUT_METHOD', '[0,1517][1080,2400]', 1087, 10123))
    # The lower window covers the entire display but is below the real activity.
    windows.insert(-1, (app, 'BASE_APPLICATION', full, 1234, 10200))
    wm = [f'  mCurrentFocus=Window{{{focus.replace(" ", " u0 ", 1)}}}', 'WINDOW MANAGER WINDOWS (dumpsys window windows)']
    inputs = ['Input Dispatcher State:', '  DispatchEnabled: true', '  DispatchFrozen: false', '  FocusedDisplayId: 0',
              '  FocusedWindows:', f"    displayId=0, name='{focus}'", '  FocusRequests:', '  Display: 0',
              '    logicalSize=1080x2400', '        transform (ROT_0) (IDENTITY)', '    Windows:']
    layers = []

    def layer(idx, name, frame, touch, flags, pid, uid, draw):
        z = len(layers)
        inputs.append(f'      {z}: name={name}, id={idx}, displayId=0, inputConfig={flags}, alpha=1, frame={frame}, globalScale=1, '
                      f'applicationInfo.name={UNTRUSTED}, applicationInfo.token=<null>, touchableRegion={touch}, '
                      f'ownerPid={pid}, ownerUid={uid}, dispatchingTimeout=5000ms, token=0x123, touchOcclusionMode=BLOCK_UNTRUSTED')
        inputs.append('    transform (ROT_0) (IDENTITY)')
        l, t, r, b = re.fullmatch(diag.BOX, frame).groups()
        reason = 'visible reason= buffer=10 frame=9' if draw else 'invisible reason=nothing to draw'
        layers.append(f'  Layer [{idx}] {UNTRUSTED}#{idx}\n    {reason}\n    bounds={{{l},{t},{b},{r}}}')

    layer(70, UNTRUSTED, full, full, 'NOT_FOCUSABLE | TRUSTED_OVERLAY | SPY', 1000, 1000, False)
    for z, (name, kind, frame, pid, uid) in enumerate(windows):
        package = 'dev.bangent.app' if name == app else UNTRUSTED
        wm.extend([f'  Window #{z} Window{{{name.replace(" ", " u0 ", 1)}}}:',
                   f'    mDisplayId=0 mSession=Session{{a77 {pid}:{uid}}} mClient={UNTRUSTED}',
                   f'    mOwnerUid={uid} showForAllUsers=false package={package} appop=NONE',
                   f'    mAttrs={{(0,0)(fillxfill) ty={kind} fmt=TRANSLUCENT}}',
                   '    mHasSurface=true isReadyForDisplay()=true mWindowRemovalAllowed=false',
                   f'    Frames: parent={full} display={full} frame={frame} last={frame} insetsChanged=false',
                   '    isOnScreen=true', '    isVisible=true'])
        idx = 50 - z * 2
        layer(idx, UNTRUSTED, frame, '<empty>', 'NO_INPUT_CHANNEL', pid, uid, True)
        flags = '0x0' if name == app else 'NOT_FOCUSABLE | TRUSTED_OVERLAY'
        region = frame
        if not z:
            if mode == 'visual-only':
                flags, region = 'NOT_TOUCHABLE | NOT_FOCUSABLE | TRUSTED_OVERLAY', '<empty>'
            if mode == 'touch-only':
                region = bar + '|' + hit
        if mode == 'unreachable' and name == app:
            region = bar
        layer(idx-1, name, frame, region, flags, pid, uid, False)
    wm.extend([f'  mGlobalConfiguration={{1.0 310mcc260mnc [{locales}] ldltr sw411dp w411dp h891dp}}', '  mTopFocusedDisplayId=0'])
    inputs.extend(['  Global Monitors: <none>', '  Connections:',
                   f"    94: channelName='{focus} (server)', status=NORMAL, monitor=false, responsive=true"])
    sf = ['Composition list', 'LayerStack=0', *reversed(layers), '', 'Input list', 'LayerStack=0', *layers, '', 'Layer Hierarchy']
    return tuple('\n'.join(lines) for lines in (wm, inputs, sf))


def evidence_test():
    controls = dict(address=[63, 763, 1017, 889])
    wm, inputs, sf = mock_stack()

    def check(label, dumps, expected, key=None):
        scene = diag.window_record(*dumps)
        proof = diag.visibility(scene, controls, '1234', False)
        require(proof['status'] == expected and (not key or proof[key]), 'synthetic ' + label + ' ' + str(proof))
        require(UNTRUSTED not in json.dumps(scene), 'raw name in scene')
        print('PASS simulated API35:', label, proof['status'])

    check('disjoint status, trusted spy, full layer below', (wm, inputs, sf), 'clear')
    check('visual not touchable', mock_stack(mode='visual-only'), 'blocked', 'visual')
    check('visible composition buffer outside WM frame', (wm, inputs, sf.replace('bounds={0,0,128,1080}', 'bounds={0,0,850,1080}')), 'blocked', 'visual')
    check('non-target full-display touch monitor at front', (wm, inputs.replace(' | SPY', ''), sf), 'blocked', 'intercept')
    check('inactive hidden tail', (wm, inputs, sf.replace('Input list', 'LayerStack=4294967295\n  Layer [33] secret\n    invisible reason=hidden\nInput list')), 'clear')
    check('extra active stack', (wm, inputs, sf.replace('Input list', 'LayerStack=1\n  Layer [33] secret\n    visible reason=buffer\nInput list')), 'unknown')
    check('touch region outside frame', mock_stack(mode='touch-only'), 'blocked', 'intercept')
    check('outside target channel', mock_stack(mode='unreachable'), 'blocked', 'outOfReach')
    check('missing type', (wm.replace('ty=STATUS_BAR', 'ty=MYSTERY'), inputs, sf), 'unknown')
    check('missing visibility', (wm.replace('isVisible=true', ''), inputs, sf), 'unknown')
    check('missing touch geometry', (wm, inputs.replace('touchableRegion=', ''), sf), 'unknown')
    check('missing composition', (wm, inputs, ''), 'unknown')
    check('unknown flags', (wm, inputs.replace('TRUSTED_OVERLAY', UNTRUSTED), sf), 'unknown')
    check('unresponsive target', (wm, inputs.replace('responsive=true', 'responsive=false'), sf), 'unknown')
    check('different display', (wm, inputs.replace('displayId=0, inputConfig=', 'displayId=1, inputConfig='), sf), 'unknown')
    check('rotated display', (wm, inputs.replace('ROT_0', 'ROT_90'), sf), 'unknown')
    check('ambiguous z', (wm, inputs.replace('1: name=', '2: name='), sf), 'unknown')
    check('unowned window', (wm, inputs.replace('name=a2 ', 'name=f3 '), sf), 'unattributed')
    check('wrong pid', (wm, inputs.replace('ownerPid=1234', 'ownerPid=2188'), sf), 'inconsistent')
    check('missing input layer', (wm, inputs, sf.replace('Layer [49]', 'Layer [42]')), 'unknown')
    check('hidden versus visible', (wm, inputs.replace('NOT_FOCUSABLE | TRUSTED_OVERLAY', 'NOT_VISIBLE | TRUSTED_OVERLAY'), sf), 'inconsistent')
    for am, expected in [('en-rUS', ['en-US']), ('mcc310-en', ['en']), ('mcc310-mnc260-en-rUS,b+zh+Hans+CN', ['en-US', 'zh-Hans-CN']),
                         ('b+zh+Hant+TW,b+sr+Latn+RS', ['zh-Hant-TW', 'sr-Latn-RS']), ('b+es+419', ['es-419']),
                         ('mcc310-mnc260', []), ('mcc310-mnc260-en-US', []), ('en-rUS,', []), ('ldltr', []), (UNTRUSTED, [])]:
        row = diag.language_record(f'config: {am}-ldltr-sw411dp-port-v35\nabi: x86_64', 'am')
        require(row['tags'] == expected and UNTRUSTED not in json.dumps(row), 'AM qualifiers')
    sources = dict(am=diag.language_record('config: mcc310-mnc260-en-rUS,b+zh+Hans+CN-ldltr-v35', 'am'),
                   wm=diag.language_record(wm, 'wm'), app=diag.language_record('Locales for dev.bangent.app for user 0 are [zh-Hans-CN]', 'app'))
    require(diag.locale_matches(diag.locale_summary(sources), 'zh') and not diag.locale_matches(diag.locale_summary(sources), 'en'), 'override distinct')
    for key, raw in [('am', 'config: en-ldltr-v35\nconfig: zh-ldltr-v35'), ('wm', 'mGlobalConfiguration={1.0 310mcc260mnc [en_GB] foo}'),
                     ('app', 'Locales for unknown.pkg for user 0 are []'), ('am', 'en-US'), ('wm', '')]:
        row = diag.language_record(raw, key)
        require(not diag.locale_matches(diag.locale_summary({**sources, key: row}), 'zh'), 'missing or conflicting locale ' + key)
    print('PASS simulated API35: system AM qualifiers, WM locale lists, override, conflict, ambiguity and redaction')


class BootAdb:
    """Synthetic input sink. It never provides a tree, pixels or an editable value."""
    targets = {'address': [63, 763, 1017, 889], 'connect': [63, 926, 1017, 1052],
               'email': [63, 530, 1017, 645], 'password': [63, 763, 1017, 889], 'sign-in': [63, 926, 1017, 1052]}

    def __init__(self, origin, request=None):
        self.origin, self.request = origin, request
        self.port = 'tcp:' + origin.rsplit(':', 1)[1]
        self.phase, self.ime = 'address', False
        self.actions = []

    def acquire(self, channel):
        require(channel == 'target-' + self.phase, 'unexpected acquisition: ' + channel)
        return dict(role=self.phase, bounds=self.targets[self.phase], pid='1234', activity=MAIN,
                    keyboard=self.ime, enabled=True)

    def __call__(self, *args, **kwargs):
        if args[0] == 'reverse':
            if args[1] == '--remove':
                self.actions.append('reverse-removed')
            if args[1] == '--list' and 'reverse-removed' not in self.actions:
                return f'host-17 {self.port} {self.port}'
            return ''
        if args[1:3] == ('am', 'force-stop'):
            self.actions.append('force-stop')
            return ''
        if args[1:] == ('pm', 'clear', checker.APP):
            return 'Success'
        if args[1:] == ('am', 'start', '-W', '-n', checker.APP + '/.MainActivity'):
            return 'Status: ok'
        if args[1:3] == ('pidof', checker.APP):
            return '1234'
        require(args[:2] == ('shell', 'input'), 'unexpected transport')
        role = self.phase
        self.actions.append(args[2])
        if args[2:] == ('keyevent', 'KEYCODE_BACK'):
            require(self.ime, 'unexpected back')
            self.ime = False
        elif args[2] == 'text':
            require(self.actions[-2] == 'tap' and args[3] == (self.origin if role == 'address' else diag.FIXTURE_LOGIN[role]),
                    'fixture rejected input')
            self.phase = {'address': 'connect', 'email': 'password', 'password': 'sign-in'}[role]
            self.ime = True
        else:
            require(args[2] == 'tap', 'unknown action')
            x, y = map(int, args[3:])
            bounds = self.targets[role]
            require(bounds[0] <= x < bounds[2] and bounds[1] <= y < bounds[3], 'missed target')
            if role in ('connect', 'sign-in'):
                require(not self.ime, 'tap behind keyboard')
                if role == 'connect':
                    self.request('health', '/api/health')
                    self.request('auth-state', '/api/auth/state')
                    self.phase = 'email'
                else:
                    self.request(uuid4().hex, '/api/auth/login', 'POST')
                    self.phase = 'sessions'
        return ''


def privacy_test():
    import first_wire as wire

    attempts = []
    fake = BootAdb('http://127.0.0.1:43127')

    def transport(*args, **kwargs):
        if args[0] == 'reverse' or args[1] in ('am', 'pm', 'pidof'):
            return fake(*args, **kwargs)
        kind = 'xml' if 'uiautomator' in args[1] else args[1]
        attempts.append(kind)
        if kind == 'xml':
            return 'UI hierchary dumped to: ' + args[1].split()[-1]
        raise RuntimeError('denied-before-read')

    with (tempfile.TemporaryDirectory() as tmp, patch.object(wire, 'adb', transport),
          patch.dict(wire.ReadingQa.tap.__globals__, adb=transport),
          patch('subprocess.Popen', side_effect=AssertionError('external process')),
          patch('socket.socket.connect', side_effect=AssertionError('external connection'))):
        root = Path(tmp)
        old = wire.ReadingQa(root)
        require(old.diagnostic_frame() is None, 'legacy read returned data')
        try:
            old.capture('legacy')
        except RuntimeError:
            pass
        require(attempts == ['xml', 'cat', 'screencap'], 'detector did not catch legacy reads')
        print('PASS synthetic control: detected before acquisition', attempts)
        attempts.clear()
        trace = wire.Trace(root / 'probe-S')
        device = wire.Device(trace.out, fake.origin, trace)
        startup = wire.Startup(device)
        source = wire.acquire

        def denied(label, call, channel):
            with patch.object(wire, 'acquire', wraps=source) as gate:
                try:
                    call()
                except wire.ObservationUnavailable:
                    pass
                else:
                    raise AssertionError('did not stop: ' + label)
                gate.assert_called_once_with(channel)
            require(not attempts, 'forbidden transport: ' + label)
            print('PASS synthetic guard:', label, channel, 'forbidden=0')

        denied('install', lambda: wire.install(None, root), 'device-preflight')
        denied('case', lambda: wire.case('en-S', None, root), 'device-preflight')
        denied('foreground', device.foreground, 'activity')
        denied('back observation', lambda: device.observe_system_back('pending'), 'ime')
        relay = type('Relay', (), dict(server_port=43127, trace=trace))
        with wire.journey(relay):
            denied('launch', lambda: wire.launch(device), 'target-address')
        require(fake.actions == ['force-stop', 'reverse-removed'] and trace.find('probe-unresolved'), 'teardown')
        print('PASS synthetic guard: force-stop and reverse removal forbidden=0')
        for role in fake.targets:
            denied('target-' + role, lambda: startup.tap(role), 'target-' + role)
            mock = BootAdb(fake.origin, lambda *args: None)
            calls = []
            def abort(channel):
                calls.append(channel)
                if channel == 'target-' + role:
                    raise ValueError(UNTRUSTED)
                return mock.acquire(channel)
            with (patch.dict(wire.ReadingQa.tap.__globals__, adb=mock), patch.object(wire, 'acquire', abort)):
                try:
                    wire.launch(device)
                except ValueError as error:
                    require(str(error) == UNTRUSTED, 'lost primary failure')
                else:
                    raise AssertionError('missing startup failure')
            require(calls[-1] == 'target-' + role and not attempts and not trace.find('frame'), 'diagnostic fallback')
            print('PASS synthetic guard: exception at', role, 'forbidden=0')
        trace('signed-in', pid='1234')
        trace('wire', channel='create', sid='new', xid='req')
        with patch.object(device, 'foreground', return_value=MAIN):
            denied('wait', lambda: device.see(lambda _: True, 'wait'), 'business-tree')
            denied('login animation', lambda: device.snap('language-and-seed'), 'business-tree')
            denied('language wait after login', lambda: device.prepare_language('en'), 'business-tree')
            with patch.object(device, 'click', return_value=None):
                denied('settings with account address', lambda: device.prepare_language('zh'), 'business-tree')
            denied('same-activity return', lambda: device.capture_page('business'), 'business-tree')
            denied('late page', lambda: device.late_create_page('new', 'req', 'seed', 'one', 'two'), 'business-tree')
            denied('reply', lambda: device.observe_reply('H-return-to-submitted-chat'), 'business-tree')
            with patch.object(device, 'diagnostic_frame', return_value=wire.Frame(b'<hierarchy/>')):
                denied('after business precheck', lambda: device.snap('exit-animation'), 'business-pixels')
            for outcome in (None, OSError(UNTRUSTED)):
                with (patch.object(device, 'diagnostic_frame', side_effect=[outcome]) as xml,
                      patch.object(wire, 'acquire', wraps=source) as gate):
                    wire.capture_failure(device)
                    xml.assert_called_once()
                    gate.assert_not_called()
            wire.capture_failure(device)
        handler = object.__new__(wire.Handler)
        handler.server, handler.path, handler.command = relay, '/api/auth/login', 'POST'
        handler.headers = {'Content-Length': '19'}
        handler.rfile = type('Reader', (), {'read': lambda *_: attempts.append('auth-body')})()
        for path in ('/api/auth/state', '/api/auth/login', '/api/auth/login?retry'):
            handler.path, handler.close_connection = path, False
            handler.relay()
            require(handler.close_connection, 'auth path opened')
        require(handler.close_connection and wire.Handler.rbufsize == 0 and not attempts, 'body prefetch or fallback')
        # No body is sent. A read past the headers would block until the socket deadline.
        client, server = socket.socketpair()
        with client, server:
            server.settimeout(1)
            client.sendall(b'POST /api/auth/login HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 19\r\n\r\n')
            with patch.object(wire.Handler, 'log_error', side_effect=AssertionError('auth read timed out')):
                wire.Handler(server, ('127.0.0.1', 1), relay)
        require(len(trace.find('probe-unresolved', reason='request-content-unproven')) == 4, 'auth read before deny')
        print('PASS synthetic guard: real socket pair, headers only, no wait for auth body forbidden=0')
        require(UNTRUSTED not in json.dumps(trace.events), 'error leaked')
        print('PASS synthetic guard: exception, XML missing/throws, no screen fallback, login body forbidden=0')


def startup_test():
    import first_wire as wire

    privacy_test()
    preparation_test()
    evidence_test()
    with tempfile.TemporaryDirectory() as tmp:
        trace = wire.Trace(Path(tmp) / 'scope')
        device = wire.Device(trace.out, 'http://127.0.0.1:43127', trace)
        fake = BootAdb(device.origin)
        for label, fields in [('foreign', dict(activity='other')), ('disabled', dict(enabled=False)),
                              ('wrong role', dict(role='sign-in')), ('no PID', dict(pid='')),
                              ('unexpected content', dict(text=UNTRUSTED)), ('invalid geometry', dict(bounds=[]))]:
            with (patch.object(wire, 'acquire', return_value={**fake.acquire('target-address'), **fields}),
                  patch.object(device, 'tap') as tap):
                try:
                    wire.Startup(device).tap('address')
                except wire.ObservationUnavailable:
                    tap.assert_not_called()
                else:
                    raise AssertionError(label)
            print('PASS rejected unsafe synthetic action target:', label)
        for role in ('address', 'email', 'password'):
            fake.phase = role
            item = fake.acquire('target-' + role)
            for interrupted in (None, dict(item, role='other'), dict(item, activity='other'), dict(item, pid='4321')):
                with (patch.object(wire, 'acquire', side_effect=[item, interrupted]), patch.object(device, 'tap'),
                      patch.object(device, 'type_text') as send):
                    try:
                        wire.Startup(device).tap(role, UNTRUSTED)
                    except wire.ObservationUnavailable:
                        send.assert_not_called()
                    else:
                        raise AssertionError('typed after interruption')
            print('PASS synthetic guard: interrupted after tap, no text sent:', role, 'forbidden=0')


def preparation_test():
    """Real kernel transfers, inert marker bytes only. No app, authentication or live server."""
    import first_wire as wire

    if not hasattr(os, 'splice'):
        raise RuntimeError('R23 preparation requires the Linux host splice primitive')
    origin = 'http://127.0.0.1:43127'
    marker = bytes(range(1, 32)) * 4
    reply = b'HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{}'
    for issue in ('ok', 'host', 'other origin', 'missing sign-in', 'early login', 'second login',
                  'prior failure', 'framing', 'no issuance', 'extra issuance', 'truncated', 'transfer failed'):
        with ExitStack() as stack:
            root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
            trace = wire.Trace(root / 'probe')
            trace('backend', attempt=uuid4().hex, service=uuid4().hex)
            db = stack.enter_context(closing(sqlite3.connect(root / 'db', isolation_level=None)))
            setup_projection(db, 'owner', 'seed', 'Harbor')
            window = wire.LoginWindow(root, 'seed', origin, trace)
            trace('startup-action', name='connect')
            trace('request', path='/api/health')
            if issue != 'early login':
                trace('request', path='/api/auth/state')
            if issue != 'missing sign-in':
                trace('startup-action', name='sign-in')
            if issue == 'second login':
                trace('request', path='/api/auth/login')
            if issue == 'prior failure':
                trace('probe-unresolved')
            client, inbound, outbound, server = [stack.enter_context(s) for _ in range(2) for s in socket.socketpair()]
            for sock in (client, inbound, outbound, server):
                sock.settimeout(1)
            upstream = HTTPConnection('127.0.0.1', 43128)
            upstream.sock = outbound
            relay = type('Relay', (), dict(server_port=43127, origin=origin, trace=trace, login=window,
                                            connection=lambda self: nullcontext(upstream)))()
            agent = 'FirstHostControl' if issue == 'host' else 'Bangent-Android/synthetic'
            address = origin if issue != 'other origin' else 'http://127.0.0.1:1'
            length = str(len(marker)) if issue != 'framing' else '-1'
            client.sendall(('POST /api/auth/login HTTP/1.1\r\nHost: 127.0.0.1:43127\r\n'
                            f'Origin: {address}\r\nUser-Agent: {agent}\r\nContent-Type: application/json\r\n'
                            f'Content-Length: {length}\r\n\r\n').encode() + (marker[:1] if issue == 'truncated' else marker))
            client.shutdown(socket.SHUT_WR)
            server.sendall(reply)
            server.shutdown(socket.SHUT_WR)
            forwarded = []
            splice = wire.splice_stream

            def transfer(source, destination, remaining=None):
                forwarded.append(remaining)
                if issue == 'transfer failed':
                    raise OSError(UNTRUSTED)
                splice(source, destination, remaining)
                if remaining is not None and issue != 'no issuance':
                    db.execute("INSERT INTO auth_sessions VALUES ('owner')")
                    if issue == 'extra issuance':
                        db.execute("INSERT INTO auth_sessions VALUES ('owner')")

            reads = []
            read = socket.SocketIO.read

            def headers_only(stream, size=-1):
                if reads[-4:] == [b'\r', b'\n', b'\r', b'\n'] or size != 1:
                    raise AssertionError('read past headers')
                value = read(stream, size)
                reads.append(value)
                return value

            with (patch.object(wire, 'splice_stream', transfer),
                  patch.object(socket.socket, 'getsockname', return_value=('127.0.0.1', 43127)),
                  patch.object(socket.SocketIO, 'read', headers_only)):
                wire.Handler(inbound, ('127.0.0.1', 1), relay)
            require(b''.join(reads).endswith(b'\r\n\r\n'), 'header read audit')
            if issue == 'ok':
                require(forwarded == [len(marker), None] and client.recv(1024) == reply
                        and server.recv(2048).split(b'\r\n\r\n')[1] == marker and window.account
                        and not trace.find('probe-unresolved'), 'opaque transfer')
                window.check_list()
                db.execute("INSERT INTO auth_sessions VALUES ('owner')")
                try:
                    window.check_list()
                except RuntimeError:
                    pass
                else:
                    raise AssertionError('extra login before list')
            else:
                require(not window.account and trace.find('probe-unresolved'), issue)
                if issue not in ('truncated', 'transfer failed', 'no issuance', 'extra issuance'):
                    require(not forwarded, issue)
            for path in trace.out.iterdir():
                require(marker not in path.read_bytes() and UNTRUSTED not in path.read_text(), 'marker leak')
            print('PASS synthetic marker, opaque socketpair preparation:', issue, 'body reads=0')


def setup_projection(db, owner, seed, title):
    db.execute('CREATE TABLE users (user_id TEXT, email TEXT)')
    db.execute('INSERT INTO users VALUES (?, ?)', (owner, diag.FIXTURE_LOGIN['email'].lower()))
    db.execute('CREATE TABLE auth_sessions (user_id TEXT NOT NULL)')
    db.execute('INSERT INTO auth_sessions VALUES (?)', (owner,))
    db.execute('CREATE TABLE sessions (user_id TEXT, session_id TEXT, title TEXT)')
    db.execute('INSERT INTO sessions VALUES (?, ?, ?)', (owner, seed, title))


def fixture(directory, name, anchors):
    import first_wire as wire
    trace = wire.Trace(directory)
    language, kind = name.split('-')
    sid, rid, port = 'observed-created-id', 'observed-request-id', 43127
    seed, seed_rid, title = uuid4().hex, uuid4().hex, 'Harbor' + uuid4().hex[:6]
    target_title, origin = 'Untitled', f'http://127.0.0.1:{port}'
    scope = dict(origin=origin, attempt=uuid4().hex, service=uuid4().hex)
    owner = 'user-' + str(uuid4())
    expected = dict(**scope, case=name, owner=owner, seed=dict(sid=seed, title=title, rid=seed_rid))
    anchors[directory] = expected
    write_json(directory, 'synthetic-setup.json', expected)
    new_chat = '新对话' if language == 'zh' else 'New chat'
    composer = '给 Bangent 发消息…' if language == 'zh' else 'Message Bangent…'
    events = trace.events

    def emit(event, **values):
        events.append(dict(event=event, **values))

    def request(xid, path, method='GET'):
        emit('request', xid=xid, path=path, method=method, source='android',
             host=f'127.0.0.1:{port}', origin=origin, localPort=port, peerHost='127.0.0.1')
        if path == '/api/auth/login':
            require(method == 'POST' and fake.phase == 'sign-in', 'login outside UI submission')
            window.begin()
            db.execute('INSERT INTO auth_sessions VALUES (?)', (owner,))
            window.finish(xid)

    def snapshot(key, session, display, text, receipts):
        path = f'/api/sessions/{session}'
        request(key, path)
        emit('forward', sid=session, xid=key)
        fields = dict(sid=session, xid=key, responseSid=session, titleHash=digest(display),
                      draft=digest(text), cursorHash=digest(session + ':0'), receipts=receipts)
        if kind in ('H', 'S'):
            fields.update(running=False, messages=state['records'][session]['api']['messages'])
        emit('snapshot', status=200, **fields)
        emit('wire', channel='snapshot', **fields)
        request(key + '-events', path + '/events')
        events[-1]['lastEventIdHash'] = fields['cursorHash']
        emit('forward', sid=session, xid=key + '-events')

    def written(record, file):
        record.update(sessionFile=dict(status='written', path=f'sessions/fixture/{file}.jsonl'),
                      fileSha256='a' * 64, sessionEntries=[dict(type='session', id=file)])

    def record(record_id, record_title, prompted=0, draft_text=''):
        return dict(db=dict(sessionId=record_id, draftHash=digest(draft_text), prompted=prompted, deleted=None),
                    api=dict(sessionId=record_id, title=record_title, draftHash=digest(draft_text), running=False,
                             host='running', receipts=[], messages=[]),
                    sessionFile=dict(status='unallocated'), sessionEntries=[])

    seed_record = record(seed, title, prompted=1)
    written(seed_record, 'seed')
    seed_record['api']['receipts'] = [seed_rid]
    seed_record['sessionEntries'].append(dict(type='custom', customType='bangent_prompt',
                                              data=dict(requestId=seed_rid, disposition='started')))
    target = record(sid, target_title)
    state = dict(records={seed: seed_record}, calls=[[1, 'fake-1', 'user', digest(title)]],
                 listed=[dict(id=seed, title=title)], nextCursor=None)

    def inventory(stage):
        emit('inventory', stage=stage, **write_json(directory, 'inventory-' + stage + '.json', state))

    emit('backend', provider='pi', model='fake/fake-1', **scope)
    emit('seed', **expected['seed'])
    emit('listener-started', port=port)
    emit('reverse', port=port, mappings=[['emulator-synthetic', f'tcp:{port}', f'tcp:{port}']])
    fake = BootAdb(origin, request)
    with tempfile.TemporaryDirectory() as tmp, closing(sqlite3.connect(Path(tmp) / 'db', isolation_level=None)) as db:
        setup_projection(db, owner, seed, title)
        window = wire.LoginWindow(Path(tmp), seed, origin, trace)
        with (patch.object(wire, 'adb', fake), patch.dict(wire.ReadingQa.tap.__globals__, adb=fake),
              patch.object(wire, 'acquire', fake.acquire)):
            wire.launch(wire.Device(directory, origin, trace))
        require(fake.phase == 'sessions' and window.owner == owner and window.account, 'mock login incomplete')
        window.check_list()
        page = db.execute('SELECT session_id, title FROM sessions WHERE user_id = ?', (owner,)).fetchall()
        for refresh in (False, True) if kind == 'S' else (False,):
            if refresh:
                request('rail', '/api/sessions')
                events[-1]['subscription'] = True
                emit('rail', kind='ready', sid=None)
                for path in ('/api/projects', '/api/settings', '/api/settings/extensions'):
                    request(uuid4().hex, path)
            key = uuid4().hex
            request(key, '/api/sessions')
            events[-1]['subscription'] = False
            emit('forward', sid=None, xid=key)
            emit('list', xid=key, rows=[dict(id=k, titleHash=digest(t)) for k, t in page])
            emit('wire', channel='list', xid=key)
    write_json(directory, 'synthetic-login.json', dict(account=window.account))
    emit('capture-start', name='language-and-seed')
    events.append(dict(frame(directory, 'language-and-seed', (new_chat,), rows=[t for _, t in page]), pid='1234'))
    inventory('seed-visible')
    state['records'][sid] = target
    request('create-transport', '/api/sessions', 'POST')
    emit('create', source='android', xid='create-transport')
    emit('forward', sid=None, xid='create-transport')
    emit('created', source='android', xid='create-transport', sid=sid, status=201)
    if kind in ('C', 'CB'):
        held = dict(channel='create', sid=sid, xid='create-transport', source='android')
        emit('hold', **held)
        inventory('create-held')
        seed_text = (title, 'ack: ' + title, composer)
        if kind == 'C':
            snapshot('seed-snapshot', seed, title, '', [seed_rid])
            request('seed-draft', f'/api/sessions/{seed}/draft', 'PUT')
            emit('draft', sid=seed, xid='seed-draft', source='android', draft=digest(OTHER))
            emit('forward', sid=seed, xid='seed-draft', draft=digest(OTHER))
            emit('draft-ack', sid=seed, xid='seed-draft', status=200, draft=digest(OTHER))
            emit('draft-persisted', sid=seed, draft=digest(OTHER))
            for label in FRAMES[kind][:2]:
                events.append(frame(directory, label, seed_text, OTHER))
            seed_record['db']['draftHash'] = seed_record['api']['draftHash'] = digest(OTHER)
            inventory('C-seed-draft-held')
        else:
            emit('system-back', phase='create-pending', result='sessions', keyboardBefore=False, keyboardAfter=False)
        emit('release')
        emit('resume', **held)
        emit('wire', **held)
        if kind == 'C':
            boundary_index = len(events) - 1
            for label in LATE_FRAMES:
                if label == LATE_FRAMES[1]:
                    snapshot('target-snapshot', sid, target_title, '', [])
                emit('capture-start', name=label)
                events.append(frame(directory, label, seed_text, OTHER))
                emit('late-create-page', name=label, sid=sid, seed=seed, xid='create-transport', page='seed',
                     displayedSid=seed, boundarySeq=boundary_index, frameSeq=len(events) - 1)
            emit('late-create-back')
            events.append(frame(directory, 'C-first-back', (new_chat, title)))
            events.append(frame(directory, 'C-returned-to-list', (new_chat, title)))
            snapshot('reopen-seed', seed, title, OTHER, [seed_rid])
            events.append(frame(directory, 'C-seed-draft-restored', seed_text, OTHER))
        else:
            emit('draft-persisted', sid=seed, draft=digest(OTHER))
        seed_record['db']['draftHash'] = seed_record['api']['draftHash'] = digest(OTHER)
    elif kind == 'D':
        target['db']['draftHash'] = target['api']['draftHash'] = digest(FIRST)
        target['sessionFile'] = dict(status='allocated-not-written', path='sessions/fixture/target.jsonl')
        request('draft-transport', f'/api/sessions/{sid}/draft', 'PUT')
        emit('draft', source='android', sid=sid, xid='draft-transport', draft=digest(FIRST))
        emit('draft-ack', sid=sid, xid='draft-transport', draft=digest(FIRST), status=200)
        emit('returned-to-list', target=sid)
        events.append(frame(directory, 'D-list-after-return', (new_chat, '所有项目' if language == 'zh' else 'All projects'), rows=(title, target_title)))
        inventory('D-list-state')
        request('reopen-transport', f'/api/sessions/{sid}')
        emit('snapshot', sid=sid, xid='reopen-transport', status=200)
        emit('wire', channel='snapshot', sid=sid, xid='reopen-transport')
        events.append(frame(directory, 'D-first-draft-reopened', (target_title, composer), FIRST))
    elif kind == 'I':
        request('prompt-transport', f'/api/sessions/{sid}/prompt', 'POST')
        emit('physical-send-tap')
        emit('prompt', source='android', sid=sid, rid=rid, xid='prompt-transport', text=digest(FIRST), plain=True)
        emit('hold', channel='request', sid=sid, rid=rid, xid='prompt-transport')
        inventory('I-request-held')
        emit('closed', channel='request', sid=sid, rid=rid, xid='prompt-transport', reason='client-eof')
    else:
        def capture(label, texts, text='', rows=()):
            emit('capture-start', name=label)
            events.append(dict(frame(directory, label, texts, text, rows), pid='1234'))

        def save(key, session, text):
            fields = dict(sid=session, draft=digest(text), xid=key)
            request(key, f'/api/sessions/{session}/draft', 'PUT')
            emit('draft', source='android', **fields)
            emit('forward', **fields)
            emit('draft-ack', status=200, **fields)
            emit('wire', channel='draft', **fields)
            if text:
                emit('draft-persisted', sid=session, draft=digest(text))
            rec = state['records'][session]
            rec['api']['draftHash'] = rec['db']['draftHash'] = digest(text)

        def lifecycle(name):
            fields = dict(sid=sid, xid='initial-events', rid=None, recordType=name,
                          packetHash=digest(name), eventIdHash=digest('id-' + name))
            emit('lifecycle', **fields)
            emit('wire', channel='lifecycle', **fields)

        def complete():
            emit('model-release')
            target['api'].update(running=False, title=FIRST)
            messages = [['user', digest(FIRST), None, None, None],
                        ['assistant', digest('ack: ' + FIRST), 'fake', 'fake-1', 'stop']]
            target['api']['messages'] = messages
            target['sessionEntries'].extend(dict(type='message', message=message) for message in messages)
            emit('run-settled', sid=sid, rid=rid)

        reply_texts = (FIRST, 'ack: ' + FIRST, composer, 'Copy prompt' if language == 'en' else '复制提示词')
        def reopen(label, stored, editor):
            capture(label + '-list', (new_chat,), rows=(title, FIRST))
            emit('reopen-touch', name=label, titleHash=digest(FIRST))
            snapshot(label + '-get', sid, FIRST, stored, [rid])
            capture(label, reply_texts, editor)

        emit('wire', channel='create', sid=sid, source='android', xid='create-transport')
        snapshot('initial', sid, target_title, '', [])
        save('first-save', sid, FIRST)
        inventory(kind + '-first-draft-saved')
        capture(kind + '-before-send', (target_title, composer), FIRST)
        emit('send-touch-start')
        request('prompt-transport', f'/api/sessions/{sid}/prompt', 'POST')
        emit('physical-send-tap')
        http = dict(sid=sid, rid=rid, xid='prompt-transport')
        emit('prompt', source='android', text=digest(FIRST), body=digest('fixture-body'), plain=True, **http)
        emit('forward', **http)
        target['db']['prompted'] = 1
        target['api'].update(receipts=[rid], running=True)
        written(target, 'target')
        target['sessionEntries'].append(dict(type='custom', customType='bangent_prompt',
                                             data=dict(requestId=rid, disposition='started')))
        emit('ack', status=200, disposition='started', **http)
        emit('hold', channel='http', **http)
        emit('stream', sid=sid, xid='initial-events', status=200)
        sse = dict(sid=sid, rid=rid, xid='initial-events', recordType='bangent_prompt_taken',
                   eventIdHash=digest('event-id'), packetHash=digest('receipt'))
        emit('receipt', started=True, **sse)
        emit('model-computed', sid=sid, rid=rid, text=digest(FIRST), role='user', model='fake-1', replyId='fake-reply-2')
        state['calls'].append([2, 'fake-1', 'user', digest(FIRST)])
        if kind == 'H':
            emit('hold', channel='sse', **sse)
            inventory('H-confirmations-held')
            capture('H-both-confirmations-withheld', (target_title, composer), FIRST)
        else:
            emit('wire', channel='sse', **sse)
            lifecycle('agent_start')
            save('clear', sid, '')
            capture('S-running', (target_title, composer, *[('Running', 'Stop'), ('运行中', '停止')][language == 'zh']))
            emit('release')
            emit('resume', channel='http', **http)
            emit('wire', channel='http', **http)
            complete()
            lifecycle('agent_settled')
            capture('S-in-place-reply', reply_texts)
        emit('leave-touch-start', sid=sid, case=kind)
        emit('left-sending-chat', sid=sid, case=kind)
        if kind == 'H':
            emit('closed', channel='http', reason='client-eof', **http)
            emit('closed', channel='sse', reason='client-eof', **sse)
        snapshot('other', seed, title, '', [seed_rid])
        save('other-save', seed, OTHER)
        if kind == 'H':
            complete()
            emit('release')
        capture(kind + '-other-chat-new-draft', (title, composer, 'ack: ' + title), OTHER)
        snapshot('other-again', seed, title, OTHER, [seed_rid])
        capture(kind + '-other-chat-draft-restored', (title, composer, 'ack: ' + title), OTHER)
        if kind == 'H':
            reopen('H-return-to-submitted-chat', FIRST, '')
            reopen('H-second-return', FIRST, '')
            inventory('H-before-replacement')
            emit('replace-touch', draft=digest(FRESH))
            save('replacement', sid, FRESH)
            capture('H-new-draft-after-return', reply_texts, FRESH)
            reopen('H-new-draft-after-reopen', FRESH, FRESH)
        else:
            reopen('S-normal-reply', '', '')
    for label in FRAMES[kind]:
        if any(row['event'] == 'frame' and row['name'] == label for row in events):
            continue
        texts, draft_text = (title,), OTHER
        if label in ('H-return-to-submitted-chat', 'S-in-place-reply', 'S-normal-reply'):
            texts, draft_text = (title, FIRST, 'ack: ' + FIRST), ''
        events.append(frame(directory, label, texts, draft_text))
    inventory(FINAL[kind])
    emit('case-finished', name=name)
    emit('force-stop', result='ok')
    emit('reverse-removed', port=port, errors=[], mappings=[])
    emit('listener-stopped', port=port)
    return sequence(events)


def synthetic_observations(directory):
    return json.loads((directory / 'synthetic-login.json').read_text())


device_observations = checker.login_observations


def gate_test(output=None):
    anchors = {}
    def observations(directory):
        return anchors[directory], synthetic_observations(directory)

    temporary = tempfile.TemporaryDirectory(prefix='first-gate-test-') if output is None else nullcontext(str(output))
    if output is not None:
        Path(output).mkdir()
    with temporary as tmp, patch.object(checker, 'login_observations', observations):
        root = Path(tmp)
        fixtures = {}
        for language in ('en', 'zh'):
            for kind in ('C', 'CB', 'D', 'I', 'H', 'S'):
                name = language + '-' + kind
                events = fixture(root / name, name, anchors)
                fixtures[name] = events
                result = evaluate_case(name, events, root / name)
                require(result['status'] == 'pass', f'positive {name}: {result}')
                require(not any(value in json.dumps(events) for value in (UNTRUSTED, *diag.FIXTURE_LOGIN.values())),
                        'preparation content in timeline')
                require(set(synthetic_observations(root / name)) == {'account'}, 'extra evidence required')
                print('PASS synthetic login and business:', name, 'visible seed + issued owner, no external taps or list grant')
                (root / name / 'timeline.jsonl').write_text(''.join(json.dumps(event) + '\n' for event in events))
        apk = '1' * 64
        qa = 'a' * 40
        manifest = {'qa': qa, 'qa-tree': 'b' * 40, 'join': 'c' * 40, 'prior-qa': 'd' * 40, 'phase1': 'f' * 40, 'phase2': '2' * 40, 'phase3': '3' * 40, **PINS,
                    'phase4': '4' * 40, 'phase5': '5' * 40, 'phase6': '6' * 40, 'phase7': '7' * 40, 'phase8': '8' * 40, 'phase9': '9' * 40,
                    'phase11': 'b' * 40, 'phase12': 'c' * 40,
                    'phase10': 'a' * 40,
                    'archive-sha256': 'e' * 64, 'verified-pristine': 'true', 'debug-apk-sha256': apk}
        (root / 'source.tsv').write_text(''.join(f'{key}\t{value}\n' for key, value in manifest.items()))
        (root / 'installed.json').write_text(json.dumps(dict(sdk=35, abi='x86_64', kvm=True, apkSha256=apk, deviceSha256=apk)))
        require(evaluate_selection(root, 'all', qa)['status'] == 'pass', 'full synthetic selection')
        with patch.object(checker, 'login_observations', device_observations), patch.object(
                checker, 'observed_file', side_effect=AssertionError('read before source proof')):
            rejected = evaluate_selection(root, 'all', qa)
            require(rejected['status'] == 'fail' and not rejected['productRed'] and len(rejected['cases']) == 12
                    and all(row == checker.unresolved() for row in rejected['cases'].values()), 'simulation escaped')
            require(evaluate_case('en-S', fixtures['en-S'], root / 'en-S') == checker.unresolved(), 'device case')
        print('PASS production rejects all 12 synthetic cases before artifact reads, no product red')
        if output is not None:
            write_json(root, 'device-rejection.json', rejected)
            (root / 'synthetic-verdict.json').write_text(json.dumps(evaluate_selection(root, 'all', qa), indent=2) + '\n')
            (root / 'SYNTHETIC.txt').write_text('Synthetic only. In-memory setup anchors, mock inputs, simulated DB and transport, 1x1 business PNGs. Not device evidence.\n')
        print('PASS complete synthetic fixtures: 12 cases and selection gate, with hash-verified PNG/XML/state files')

        def negative(name, label, mutate, expected, status='probe-failure', no_red=False):
            events = deepcopy(fixtures[name])
            mutate(events)
            result = evaluate_case(name, sequence(events), root / name)
            require(result['status'] == status and expected in result['probeFailures'] + result['productRed'],
                    f'negative {label}: {result}')
            if no_red:
                require(not result['productRed'], f'false product-red {label}: {result}')
            if output is not None:
                write_json(root, f'negative-{len(list(root.glob("negative-*.json"))):02d}.json',
                           dict(label=label, case=name, artifactDirectory=name, events=events, result=result))
            print(f'PASS rejected {label}: {status} / {expected}')

        def discard(events, event, **fields):
            events[:] = [row for row in events if not (row['event'] == event
                         and all(row.get(key) == value for key, value in fields.items()))]

        for name in fixtures:
            label = FRAMES[name.split('-')[1]][0]
            negative(name, name + ' missing first business frame', lambda rows: discard(rows, 'frame', name=label),
                     'missing-frame:' + label)

        def forged_pending(events):
            discard(events, 'inventory', stage='create-held')
            events.append(dict(event='client-waiting-create', sid='observed-created-id', persisted=True))
        negative('en-C', 'persisted=True without API/DB artifact', forged_pending, 'pending-create-api-db-not-observed')

        def forged_seed(events):
            item = next(row for row in events if row['event'] == 'frame' and row['name'] == 'language-and-seed')
            replacement = frame(root / 'en-C', 'forged-language', ('New chat',))
            item.update({key: value for key, value in replacement.items() if key != 'name'})
            events.append(dict(event='seed-visible-reference', **anchors[root / 'en-C']['seed']))
        negative('en-C', 'seed-visible-reference without visible node', forged_seed, 'recognizable-existing-chat-not-visible')

        def forged_unreceived(events):
            discard(events, 'hold', channel='request')
            discard(events, 'closed', channel='request')
            events.append(dict(event='client-request-withheld', sid='observed-created-id', receivedByServer=False))
        negative('en-I', 'receivedByServer=False without socket hold/EOF', forged_unreceived, 'unreceived-request-socket-boundary-missing')

        def forwarded(events):
            events.insert(-2, dict(event='forward', sid='observed-created-id', rid='observed-request-id', xid='prompt-transport'))
            events.append(dict(event='client-request-withheld', sid='observed-created-id',
                               rid='observed-request-id', receivedByServer=False))
        negative('en-I', 'receivedByServer=False contradicted by forward', forwarded, 'withheld-request-was-forwarded')

        for field in ('piReceiptIntercepted', 'httpWire', 'sseWire'):
            def forged_confirmation(events, field=field):
                if field == 'piReceiptIntercepted':
                    discard(events, 'receipt')
                else:
                    channel = 'http' if field == 'httpWire' else 'sse'
                    discard(events, 'hold', channel=channel)
                    discard(events, 'closed', channel=channel)
                events.append(dict(event='service-received-ui-unconfirmed', sid='observed-created-id',
                                   rid='observed-request-id', piReceiptIntercepted=True, httpWire=False, sseWire=False))
            expected = 'pi-sse-receipt-not-linked' if field == 'piReceiptIntercepted' else ('http' if field == 'httpWire' else 'sse') + '-confirmation-socket-boundary-missing'
            negative('en-H', field + ' literal without matching transport', forged_confirmation, expected)

        negative('en-C', 'missing creation', lambda rows: discard(rows, 'created'), 'android-session-create-not-unique')
        negative('en-H', 'receipt from another request',
                 lambda rows: next(row for row in rows if row['event'] == 'receipt').update(rid='other-request'),
                 'pi-sse-receipt-not-linked')
        negative('en-H', 'model call from another request',
                 lambda rows: next(row for row in rows if row['event'] == 'model-computed').update(rid='other-request'),
                 'actual-model-execution-not-proven')
        negative('en-C', 'wrong reverse port',
                 lambda rows: next(row for row in rows if row['event'] == 'reverse').update(mappings=[['serial', 'tcp:1', 'tcp:1']]),
                 'reverse-endpoint-mismatch')
        negative('en-C', 'wrong actual request endpoint',
                 lambda rows: next(row for row in rows if row['event'] == 'request').update(localPort=1),
                 'app-request-endpoint-mismatch')
        negative('en-C', 'listener closed before journey',
                 lambda rows: rows.insert(3, rows.pop()), 'relay-lifecycle-incomplete')

        def change_frame(events, label, replacement):
            row = next(row for row in events if row['event'] == 'frame' and row['name'] == label)
            row.update({key: value for key, value in replacement.items() if key != 'name'})

        def contradictory_ui(events):
            change_frame(events, 'C-after-late-create', frame(root / 'en-C', 'wrong-product-page', ('New chat',)))
            observed = next(row for row in events if row['event'] == 'late-create-page')
            observed.update(page='sessions', displayedSid=None, seedDraftVisible=True)
        negative('en-C', 'actual list after late create even with literal draft-success flag', contradictory_ui,
                 'late-create-page-identity-not-proven:C-after-late-create', no_red=True)

        def find(rows, event, **keys):
            return next(row for row in rows if row['event'] == event and keys.items() <= row.items())

        def rewrite_inventory(name, events, stage, suffix, edit):
            directory = root / name
            row = next(row for row in events if row['event'] == 'inventory' and row['stage'] == stage)
            payload = json.loads((directory / row['filename']).read_text())
            edit(payload)
            row.update(write_json(directory, 'modified-' + suffix + '.json', payload))

        for name in ('en-S', 'zh-S'):
            directory = root / name
            expected = anchors[directory]
            current = fixtures[name]
            label = '新对话' if name.startswith('zh') else 'New chat'
            prior = tempfile.TemporaryDirectory() if output is None else nullcontext(root / 'replay')
            with prior as previous_root:
                Path(previous_root).mkdir(exist_ok=True)
                previous = Path(previous_root) / name
                old = fixture(previous, name, {})
                stale = synthetic_observations(previous)
                with patch.object(checker, 'login_observations', return_value=(expected, stale)):
                    replay = evaluate_case(name, old, previous)
                    require(replay['status'] == 'probe-failure' and not replay['productRed'], 'whole-attempt replay')
                    if output is not None:
                        write_json(previous, 'replay.json', dict(events=old, result=replay))
                print('PASS rejected synthetic observation:', name, 'whole prior attempt with matching old artifacts')
            old_seed = find(old, 'seed')

            def before(rows, row, other):
                rows.remove(row)
                rows.insert(rows.index(other), row)

            for issue, mutate in (
                ('missing clear', lambda rows: discard(rows, 'startup-command', name='clear')),
                ('launch rejected', lambda rows: find(rows, 'startup-result', name='start').update(result='rejected')),
                ('no Connect', lambda rows: discard(rows, 'startup-action', name='connect')),
                ('no sign-in', lambda rows: discard(rows, 'startup-action', name='sign-in')),
                ('missing login', lambda rows: discard(rows, 'request', path='/api/auth/login')),
                ('host login', lambda rows: find(rows, 'request', path='/api/auth/login').update(source='host')),
                ('cached authorization', lambda rows: find(rows, 'request', path='/api/auth/state').update(path='/api/auth/me')),
                ('wrong login port', lambda rows: find(rows, 'request', path='/api/auth/login').update(localPort=1)),
                ('wrong list service', lambda rows: find(rows, 'request', path='/api/sessions').update(host='127.0.0.1:1')),
                ('wrong attempt', lambda rows: find(rows, 'backend').update(attempt=stale['account']['attempt'])),
                ('stale seed', lambda rows: find(rows, 'seed').update(sid=old_seed['sid'], rid=old_seed['rid'])),
                ('list before login', lambda rows: before(rows, find(rows, 'request', path='/api/sessions'),
                                                         find(rows, 'request', path='/api/auth/login'))),
                ('login boundary after list', lambda rows: before(rows, find(rows, 'list'), find(rows, 'auth-boundary'))),
                ('frame started before response', lambda rows: before(rows, find(rows, 'capture-start'), find(rows, 'list'))),
                ('missing post-login list', lambda rows: discard(rows, 'request', path='/api/sessions', method='GET')),
                ('no list forward', lambda rows: discard(rows, 'forward', xid=find(rows, 'list')['xid'])),
                ('SSE not a listing', lambda rows: find(rows, 'request', path='/api/sessions').update(subscription=True)),
                ('missing list result', lambda rows: discard(rows, 'list')),
                ('no list delivery', lambda rows: discard(rows, 'wire', channel='list')),
                ('unrelated session', lambda rows: find(rows, 'list')['rows'][0].update(id=old_seed['sid'])),
                ('wrong title', lambda rows: find(rows, 'list')['rows'][0].update(titleHash=digest(old_seed['title']))),
                ('different session on refresh', lambda rows: checker.matches(rows, 'list')[-1]['rows'][0].update(id=old_seed['sid'])),
                ('unlinked refresh', lambda rows: checker.matches(rows, 'list')[-1].update(xid='stale')),
                ('session refresh at host', lambda rows: checker.matches(rows, 'request', subscription=False)[-1].update(source='host')),
                ('wrong DB scope', lambda rows: find(rows, 'backend').update(service=uuid4().hex)),
                ('login repeated', lambda rows: rows.append(dict(find(rows, 'request', path='/api/auth/login'), xid=uuid4().hex))),
                ('host list', lambda rows: find(rows, 'request', path='/api/sessions').update(source='host')),
                ('host setup instead', lambda rows: find(rows, 'request', path='/api/auth/login').update(path='/api/auth/setup')),
                ('login before submit', lambda rows: before(rows, find(rows, 'request', path='/api/auth/login'),
                                                         find(rows, 'startup-action', name='sign-in'))),
                ('missing list PID', lambda rows: find(rows, 'frame', name='language-and-seed').update(pid='')),
                ('self-reported success', lambda rows: rows.append(dict(event='signed-in', pid='1234'))),
                ('unexpected login frame', lambda rows: rows.insert(1, dict(event='frame', name='forbidden'))),
                ('returned to login', lambda rows: rows.append(dict(event='probe-unresolved'))),
                ('no force stop', lambda rows: discard(rows, 'force-stop')),
            ):
                negative(name, name + ' ' + issue, mutate, 'startup-not-proven', no_red=True)
            for issue, titles in [('stale row', [old_seed['title']]), ('title prefix', [expected['seed']['title'] + 'other']),
                                  ('ambiguous row', [expected['seed']['title']] * 2)]:
                negative(name, name + ' ' + issue, lambda rows: change_frame(rows, 'language-and-seed',
                         frame(directory, issue.replace(' ', '-'), (label,), rows=titles)),
                         'recognizable-existing-chat-not-visible', no_red=True)
            negative(name, name + ' old receipt in inventory', lambda rows: rewrite_inventory(name, rows, 'seed-visible',
                     'old-seed', lambda p: p['records'][expected['seed']['sid']]['api'].update(receipts=[old_seed['rid']])),
                     'fresh-seed-not-proven', no_red=True)

            for issue, mutate in (
                ('no source', lambda p: p.clear()),
                ('old account evidence', lambda p: p.update(account=stale['account'])),
                ('mixed sources', lambda p: p['account'].update(after=stale['account']['after'])),
                ('wrong account', lambda p: p['account'].update(after=p['account']['before'] + [[2, 'other']])),
                ('fixed stub', lambda p: p['account'].update(after=p['account']['before'])),
                ('setup row replaced', lambda p: p['account'].update(after=[[2, expected['owner']], [3, expected['owner']]])),
                ('host row repeated', lambda p: p['account'].update(after=p['account']['before'] * 2)),
                ('count only', lambda p: p['account'].update(before=1, after=2)),
                ('fake row number', lambda p: p['account']['after'][0].__setitem__(0, True)),
                ('extra issuance', lambda p: p['account']['after'].append([3, expected['owner']])),
                ('wrong service instance', lambda p: p['account'].update(service=uuid4().hex)),
                ('wrong account origin', lambda p: p['account'].update(origin='http://127.0.0.1:1')),
                ('wrong login transaction', lambda p: p['account'].update(xid=uuid4().hex)),
                ('wrong issuance time', lambda p: p['account'].update(at=find(current, 'list')['seq'])),
                ('request alone', lambda p: p.pop('account')),
                ('status only', lambda p: p.update(account=dict(status=200))),
                ('self reported', lambda p: p.update(account=dict(success=True, accountMatches=True))),
            ):
                proof = synthetic_observations(directory)
                mutate(proof)
                with patch.object(checker, 'login_observations', return_value=(expected, proof)):
                    result = evaluate_case(name, current, directory)
                require(result['status'] == 'probe-failure' and 'startup-not-proven' in result['probeFailures']
                        and not result['productRed'], issue)
                if output is not None:
                    write_json(root, name + '-' + issue.replace(' ', '-') + '.json', dict(observed=proof, result=result))
                print('PASS rejected synthetic observation:', name, issue)

        def created_page(events, language='en', samples=LATE_FRAMES[1:]):
            directory = root / (language + '-C')
            composer, greeting = ('Message Bangent…', 'Say hello') if language == 'en' else ('给 Bangent 发消息…', '打个招呼')
            for label in samples:
                change_frame(events, label, frame(directory, 'late-created-' + label, ('Untitled', greeting, composer)))
                find(events, 'late-create-page', name=label).update(page='created', displayedSid='observed-created-id')
            seed_title = find(events, 'seed')['title']
            change_frame(events, 'C-first-back', frame(directory, 'back-to-seed', (seed_title, 'ack: ' + seed_title, composer), OTHER))

        for language in ('en', 'zh'):
            negative(language + '-C', language + ' confirmed takeover after seed, cursor follow and two created frames',
                     lambda rows: created_page(rows, language), 'late-create-took-over-competing-chat', status='product-red')

        unproven = 'late-create-android-consumption-unproven'
        def unconsumed(rows):
            for row in rows:
                if row.get('xid', '').startswith('target-snapshot'):
                    row.update(event='client-consumed-create', consumed=True)
        negative('en-C', 'first seed frame lost the competing draft',
                 lambda rows: change_frame(rows, LATE_FRAMES[0], frame(root / 'en-C', 'blank-draft',
                                                                       (find(rows, 'seed')['title'], 'Message Bangent…'))),
                 'late-create-initial-seed-draft-unproven', no_red=True)
        negative('en-C', 'wire and stable seed with only literal consumed flags', unconsumed, unproven, no_red=True)
        negative('en-C', 'stable created title without Android snapshot',
                 lambda rows: (created_page(rows), unconsumed(rows)), unproven, no_red=True)
        negative('en-C', 'resume without response on wire or observed EOF',
                 lambda rows: discard(rows, 'wire', channel='create'), 'create-boundary-not-resolved', no_red=True)
        negative('en-C', 'socket EOF is not proof of Android cancellation',
                 lambda rows: find(rows, 'wire', channel='create').update(event='closed', reason='client-eof'),
                 'late-create-wire-chain-not-proven', no_red=True)
        negative('en-C', 'snapshot delivered without cursor follow',
                 lambda rows: discard(rows, 'request', xid='target-snapshot-events'), unproven, no_red=True)
        for label, event, xid, fields in (
            ('snapshot of wrong session', 'request', 'target-snapshot', dict(path='/api/sessions/' + anchors[root / 'en-C']['seed']['sid'])),
            ('snapshot from host', 'request', 'target-snapshot', dict(source='host')),
            ('response body for different session', 'snapshot', 'target-snapshot', dict(responseSid='another-sid')),
            ('snapshot wire missing transport link', 'wire', 'target-snapshot', dict(xid='another-xid')),
            ('subscription from host', 'request', 'target-snapshot-events', dict(source='host')),
            ('subscription for another session', 'request', 'target-snapshot-events', dict(path='/api/sessions/another/events')),
            ('subscription for unrelated cursor', 'request', 'target-snapshot-events', dict(lastEventIdHash=digest('other'))),
            ('subscription has no cursor proof', 'request', 'target-snapshot-events', dict(lastEventIdHash=None)),
        ):
            negative('en-C', label, lambda rows: find(rows, event, xid=xid).update(fields), unproven, no_red=True)

        def late_subscription(rows):
            follow = [r for r in rows if r.get('xid') == 'target-snapshot-events']
            discard(rows, 'request', xid='target-snapshot-events')
            discard(rows, 'forward', xid='target-snapshot-events')
            index = rows.index(find(rows, 'late-create-back'))
            rows[index:index] = follow
            for row in rows:
                if row['event'] == 'late-create-page':
                    row['frameSeq'] = rows.index(find(rows, 'frame', name=row['name']))
        negative('en-C', 'consumed only after both seed observations', late_subscription, unproven, no_red=True)
        negative('en-C', 'one observation of takeover', lambda rows: created_page(rows, samples=LATE_FRAMES[2:]),
                 'late-create-page-not-stable', no_red=True)
        negative('en-C', 'single post-consumption frame', lambda rows: discard(rows, 'frame', name=LATE_FRAMES[2]),
                 'missing-frame:' + LATE_FRAMES[2], no_red=True)
        negative('en-C', 'two observations reuse first frame files',
                 lambda rows: change_frame(rows, LATE_FRAMES[2], find(rows, 'frame', name=LATE_FRAMES[1])),
                 'late-create-reused-capture', no_red=True)
        negative('en-C', 'takeover without seed draft ack',
                 lambda rows: (created_page(rows), find(rows, 'draft-ack').update(status=503)),
                 'competing-chat-before-return-unproven', no_red=True)
        negative('en-C', 'competing PUT without retained API/DB sample',
                 lambda rows: discard(rows, 'inventory', stage='C-seed-draft-held'),
                 'inventory-unverifiable:C-seed-draft-held', no_red=True)
        negative('en-C', 'ambiguous second target request after both samples',
                 lambda rows: rows.insert(rows.index(find(rows, 'late-create-back')),
                                          dict(find(rows, 'request', xid='target-snapshot'), xid='later-snapshot')),
                 unproven, no_red=True)
        negative('en-C', 'wrong create xid on observed page',
                 lambda rows: find(rows, 'late-create-page', name=LATE_FRAMES[2]).update(xid='wrong'),
                 'late-create-page-identity-not-proven:' + LATE_FRAMES[2], no_red=True)
        negative('en-C', 'created label contradicts XML',
                 lambda rows: find(rows, 'late-create-page', name=LATE_FRAMES[2]).update(page='created', displayedSid='observed-created-id'),
                 'late-create-page-identity-not-proven:' + LATE_FRAMES[2], no_red=True)
        negative('en-C', 'created chat after back but no fresh seed snapshot',
                 lambda rows: (created_page(rows), find(rows, 'snapshot', xid='reopen-seed').update(draft=digest(''))),
                 'late-create-back-stack-or-reopen-unproven', no_red=True)

        for suffix, edit, expected in (
            ('no-rows', lambda p: p.pop('listed'), 'inventory-unverifiable:D-list-state'),
            ('row-invalid', lambda p: p['listed'].append({'id': None}), 'inventory-unverifiable:D-list-state'),
            ('pagination', lambda p: p.update(nextCursor='more'), 'unsent-draft-list-observation-incomplete'),
            ('no-record', lambda p: p['records'].pop('observed-created-id'), 'unsent-draft-api-db-missing'),
            ('file-unproven', lambda p: p['records']['observed-created-id'].pop('sessionFile'),
             'unsent-draft-api-db-missing:session-file-unproven'),
        ):
            negative('en-D', 'D ' + suffix, lambda rows: rewrite_inventory('en-D', rows, 'D-list-state', suffix, edit),
                     expected, no_red=True)
        negative('en-D', 'D missing inventory', lambda rows: discard(rows, 'inventory', stage='D-list-state'),
                 'inventory-unverifiable:D-list-state', no_red=True)

        def ui_only_row(proof):
            proof['listed'] = [row for row in proof['listed'] if row['id'] != 'observed-created-id']
        events = deepcopy(fixtures['en-D'])
        rewrite_inventory('en-D', events, 'D-list-state', 'D-ui-only', ui_only_row)
        require(evaluate_case('en-D', events, root / 'en-D')['status'] == 'pass',
                'a visible retained local row with a linked reopen remains findable even when the API does not list it')
        print('PASS visible D row plus linked reopen proves findability when the API page omits the unprompted session')

        def missing_list_row(rows, api_lists=False):
            change_frame(rows, 'D-list-after-return',
                         frame(root / 'en-D', 'D-listed-seed-only', ('New chat', 'All projects'), rows=(find(rows, 'seed')['title'],)))
            discard(rows, 'frame', name='D-first-draft-reopened')
            if api_lists:
                rewrite_inventory('en-D', rows, 'D-list-state', 'D-api-lists',
                                  lambda p: p['listed'].append(dict(id='observed-created-id', title='Untitled')))
        negative('en-D', 'complete API and visible list both exclude saved draft', missing_list_row,
                 'unsent-first-draft-not-findable-in-chat-list', status='product-red')
        negative('en-D', 'API lists target but UI identity is not established', lambda rows: missing_list_row(rows, True),
                 'unsent-draft-api-ui-list-identity-unproven', no_red=True)
        negative('en-D', 'D title alone not a linked reopen', lambda rows: discard(rows, 'request', xid='reopen-transport'),
                 'listed-unsent-session-was-not-reopened', no_red=True)
        negative('en-S', 'cleanup evidence absent', lambda rows: discard(rows, 'reverse-removed'),
                 'reverse-removal-not-proven', no_red=True)
        negative('en-H', 'cleanup reports surviving reverse endpoint',
                 lambda rows: next(r for r in rows if r['event'] == 'reverse-removed').update(
                     mappings=[['serial', 'tcp:43127', 'tcp:9']]), 'reverse-removal-not-proven', no_red=True)
        for kind in ('H', 'S'):
            def target_record(proof):
                return proof['records']['observed-created-id']
            for suffix, edit, expected in (
                ('no-file', lambda p: target_record(p).pop('sessionFile'), 'created-session-inventory-missing:session-file-unproven'),
                ('missing-after-accept', lambda p: target_record(p).update(sessionFile=dict(status='allocated-not-written',
                   path='sessions/fixture/target.jsonl')), 'created-session-inventory-missing:session-file-unproven'),
                ('wrong-file-rid', lambda p: next(e['data'] for e in target_record(p)['sessionEntries']
                   if e.get('customType') == 'bangent_prompt').update(requestId='different-rid'),
                   'request-id-api-session-file-receipt-missing'),
                ('absent-model', lambda p: p['calls'].pop(), 'actual-model-execution-not-proven'),
            ):
                negative('en-' + kind, f'{kind} {suffix}', lambda rows: rewrite_inventory('en-' + kind, rows, FINAL[kind], suffix, edit),
                         expected, no_red=True)
            def alter_editor(rows, label, text):
                page = find(rows, 'frame', name=label)
                directory = root / case
                xml = ET.parse(directory / page['xml'])
                field, = [n for n in xml.iter('node') if n.get('class') == 'android.widget.EditText']
                if text is None:
                    xml.getroot().remove(field)
                else:
                    field.set('text', text)
                raw = ET.tostring(xml.getroot())
                filename = f'mutated-{label}-{text or ("missing" if text is None else "blank")}.xml'
                (directory / filename).write_bytes(raw)
                page.update(xml=filename, xmlSha256=sha256(raw).hexdigest())

            def move_before(rows, item, destination):
                rows.remove(item)
                rows.insert(rows.index(destination), item)

            def forge(rows, event, **fields):
                discard(rows, event, **fields)
                rows.append(dict(event='synthetic-success', accepted=True, consumed=True, running=True, editorEmpty=True))

            for language in ('en', 'zh'):
                case = language + '-' + kind
                def reject(label, mutation, expected):
                    negative(case, case + ' ' + label, mutation, expected, no_red=True)

                reject('first save ack removed', lambda rows: discard(rows, 'draft-ack', xid='first-save'),
                       'saved-first-draft-before-single-submit-unproven')
                reject('POST before first draft saved', lambda rows: move_before(rows, find(rows, 'request', xid='prompt-transport'),
                       find(rows, 'draft', xid='first-save')), 'saved-first-draft-before-single-submit-unproven')
                reject('unrelated cursor', lambda rows: find(rows, 'request', xid='initial-events').update(lastEventIdHash=digest('other')),
                       'submission-live-stream-not-linked')
                reject('extra write', lambda rows: rows.append(dict(find(rows, 'request', xid='first-save'), xid='unobserved-write')),
                       'session-write-sequence-unproven')
                reject('new process', lambda rows: find(rows, 'frame', name=FRAMES[kind][-1]).update(pid='4321'),
                       'same-android-process-unproven')
                reject('host request in place of Android', lambda rows: find(rows, 'request', xid='initial-events').update(source='host'),
                       'submission-live-stream-not-linked')
                reject('two model executions', lambda rows: rows.append(dict(find(rows, 'model-computed'))),
                       'single-model-run-or-release-unproven')
                if kind == 'H':
                    for slot in ('H-return-to-submitted-chat', 'H-second-return'):
                        negative(case, case + ' old text returned on ' + slot, lambda rows: alter_editor(rows, slot, FIRST),
                                 'accepted-message-resurfaced-as-draft', status='product-red')
                        reject('missing editor ' + slot, lambda rows: alter_editor(rows, slot, None),
                               'loaded-reply-or-editor-unproven:' + slot)
                        reject('old text but wrong snapshot receipt ' + slot,
                               lambda rows: (alter_editor(rows, slot, FIRST), find(rows, 'snapshot', xid=slot + '-get').update(receipts=['other'])),
                               'fresh-reopen-snapshot-unproven:' + slot)
                    def fail_after_red(rows):
                        alter_editor(rows, 'H-return-to-submitted-chat', FIRST)
                        discard(rows, 'frame', name='H-new-draft-after-reopen')
                        rows.append(dict(event='probe-failed', errorType='SyntheticFailure'))
                    negative(case, case + ' first real contradiction survives a later capture failure', fail_after_red,
                             'accepted-message-resurfaced-as-draft')
                    reject('first return frame reused instead of second GET',
                           lambda rows: forge(rows, 'request', xid='H-second-return-get'),
                           'fresh-reopen-snapshot-unproven:H-second-return')
                    reject('old server draft missing', lambda rows: rewrite_inventory(case, rows, 'H-before-replacement', 'empty-server',
                           lambda proof: [target_record(proof)[k].update(draftHash=digest('')) for k in ('db', 'api')]),
                           'old-to-new-draft-replacement-unproven')
                    reject('HTTP arrived despite hold', lambda rows: rows.append(dict(find(rows, 'hold', channel='http'), event='wire')),
                           'http-confirmation-reached-client')
                    reject('socket closed before leave', lambda rows: move_before(rows, find(rows, 'closed', channel='sse'),
                           find(rows, 'leave-touch-start')), 'sse-confirmation-socket-boundary-missing')
                    reject('no actual second list', lambda rows: discard(rows, 'frame', name='H-second-return-list'),
                           'fresh-reopen-snapshot-unproven:H-second-return')
                    negative(case, case + ' replacement lost after reopening',
                             lambda rows: alter_editor(rows, 'H-new-draft-after-reopen', ''),
                             'draft-not-restored:H-new-draft-after-reopen', status='product-red')
                    negative(case, case + ' replacement crossed into seed',
                             lambda rows: alter_editor(rows, 'H-other-chat-draft-restored', FRESH),
                             'draft-not-restored:H-other-chat-draft-restored', status='product-red')
                else:
                    live = 'live-receipt-clear-before-http-unproven'
                    lifecycle = 'same-stream-agent-start-and-settle-unproven'
                    reject('HTTP precedes clear', lambda rows: move_before(rows, find(rows, 'wire', channel='http'),
                           find(rows, 'request', xid='clear')), live)
                    reject('receipt follows clear', lambda rows: move_before(rows, find(rows, 'request', xid='clear'),
                           find(rows, 'wire', channel='sse')), live)
                    reject('wire only no clear', lambda rows: forge(rows, 'draft', xid='clear'), live)
                    reject('wrong request on wire', lambda rows: find(rows, 'wire', channel='sse').update(rid='another'), live)
                    reject('running observation after HTTP release', lambda rows: move_before(rows, find(rows, 'release'),
                           find(rows, 'frame', name='S-running')), live)
                    reject('missing actual running editor', lambda rows: alter_editor(rows, 'S-running', None),
                           'live-android-running-state-unproven')
                    reject('wrong lifecycle connection', lambda rows: find(rows, 'lifecycle', recordType='agent_start').update(xid='elsewhere'), lifecycle)
                    reject('wrong lifecycle packet', lambda rows: find(rows, 'wire', recordType='agent_start').update(packetHash=digest('wrong')), lifecycle)
                    reject('no upstream start', lambda rows: forge(rows, 'lifecycle', recordType='agent_start'), lifecycle)
                    reject('upstream start before POST', lambda rows: move_before(rows, find(rows, 'lifecycle', recordType='agent_start'),
                           find(rows, 'prompt')), lifecycle)
                    reject('unrelated receipt packet', lambda rows: find(rows, 'wire', channel='sse').update(packetHash=digest('another')), live)
                    reject('no running screenshot', lambda rows: forge(rows, 'frame', name='S-running'),
                           'live-android-running-state-unproven')
                    reject('snapshot refetch', lambda rows: rows.insert(rows.index(find(rows, 'draft', xid='clear')),
                           dict(find(rows, 'request', xid='initial'), xid='refetch')), 'unexpected-or-missing-target-snapshot')
                    negative(case, case + ' acknowledged text visible in place', lambda rows: alter_editor(rows, 'S-in-place-reply', FIRST),
                             'normal-send-left-text-in-composer', status='product-red')


def relay_test():
    import first_wire as wire

    class Upstream(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def do_GET(self):
            if self.path.endswith('/events'):
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.end_headers()
                if self.path == '/api/sessions/live-sid/events':
                    require(self.server.prompted.wait(2), 'live test prompt missing')
                    self.wfile.write(b'id: synthetic:1\ndata: {"type":"bangent_prompt_taken","requestId":"live-rid","started":true}\n\n'
                                     b'id: synthetic:2\ndata: {"type":"agent_start"}\n\n')
                    self.wfile.flush()
                    require(self.server.completed.wait(3), 'live test release missing')
                    self.wfile.write(b'id: synthetic:3\ndata: {"type":"agent_settled"}\n\n')
                    return
                self.wfile.write(b'id: synthetic:10\ndata: {"type":"bangent_prompt_taken","requestId":"held-rid","started":true}\n\n')
                self.wfile.flush()
                self.server.cancelled.wait(5)
                return
            body = (b'{"session":{"id":"C-sid","title":"Untitled"},"cursor":"fixture:51","draft":""}'
                    if self.path == '/api/sessions/C-sid' else b'{"ok":true}')
            if self.path == '/api/sessions?limit=100':
                body = b'{"sessions":[{"id":"result-sid","title":"TestHarbor"}]}'
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_PUT(self):
            require(self.path == '/api/sessions/live-sid/draft' and
                    json.loads(self.rfile.read(int(self.headers['Content-Length']))) == {'draft': ''}, 'unexpected draft')
            self.send_response(200)
            self.send_header('Content-Length', '2')
            self.end_headers()
            self.wfile.write(b'{}')

        def do_POST(self):
            self.rfile.read(int(self.headers.get('Content-Length', '0')))
            if self.path == '/api/sessions/live-sid/prompt':
                self.server.prompted.set()
            if self.path == '/v1/chat/completions':
                body = b'data: {"id":"fake-reply-7","choices":[{"delta":{"content":"ack"}}]}\n\ndata: [DONE]\n\n'
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            creating = self.path == '/api/sessions'
            body = b'{"session":{"id":"C-sid"}}' if creating else b'{"disposition":"started"}'
            self.send_response(201 if creating else 200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    class Expected(Exception):
        pass

    initial = {thread.ident for thread in threads()}
    with tempfile.TemporaryDirectory(prefix='first-relay-test-') as tmp:
        trace = wire.Trace(Path(tmp) / 'trace')
        with wire.FixtureServer(Upstream, 0, trace) as upstream:
            with closing(wire.Api(upstream.server_port).open('/api/health')) as control:
                response = control.getresponse()
                require(response.status == 200 and json.loads(response.read())['ok'], 'host API connection')
            require(wire.Api(upstream.server_port).read('/api/health')['ok'], 'Api.read closing contract')
            for exceptional in (False, True):
                relay = wire.Relay(upstream.server_port, trace, 'I')
                pending = None
                try:
                    with relay:
                        require(relay.thread.is_alive(), 'serving thread not started')
                        with closing(HTTPConnection('127.0.0.1', relay.server_port, timeout=2)) as client:
                            client.request('GET', '/api/health')
                            response = client.getresponse()
                            require(response.status == 200 and json.loads(response.read())['ok'], 'relay not serving')
                        pending = socket.create_connection(('127.0.0.1', relay.server_port), timeout=2)
                        body = json.dumps(dict(requestId='held-rid', text=FIRST)).encode()
                        pending.sendall(f'POST /api/sessions/held-sid/prompt HTTP/1.1\r\nHost: 127.0.0.1:{relay.server_port}\r\nContent-Length: {len(body)}\r\n\r\n'.encode() + body)
                        trace.need('hold', channel='request', sid='held-sid', rid='held-rid')
                        if exceptional:
                            raise Expected()
                except Expected:
                    require(exceptional, 'unexpected exception')
                finally:
                    if pending is not None:
                        pending.close()
                require(not relay.thread.is_alive() and relay.fileno() == -1 and not relay.sockets, 'relay thread/socket leak')
                with socket.socket() as closed:
                    require(closed.connect_ex(('127.0.0.1', relay.server_port)) != 0, 'relay listener still accepts')
                print('PASS Relay creation -> real HTTP service -> held request -> ' + ('exception' if exceptional else 'normal') + ' teardown')
            with wire.Relay(upstream.server_port, trace, 'C') as relay:
                headers = {'User-Agent': 'Bangent-Android/synthetic-host'}
                with closing(HTTPConnection('127.0.0.1', relay.server_port, timeout=2)) as client:
                    client.request('GET', '/api/sessions?limit=100', headers={**headers, 'Origin': relay.origin})
                    page = json.loads(client.getresponse().read())['sessions']
                sent = trace.need('wire', channel='list')
                key = sent['xid']
                request = trace.need('request', source='android', xid=key, origin=relay.origin, subscription=False)
                rows = trace.need('list', xid=key)
                require(checker.ordered(request, trace.need('forward', xid=key), rows, sent)
                        and rows['rows'] == [dict(id=r['id'], titleHash=digest(r['title'])) for r in page]
                        and 'TestHarbor' not in (trace.out / 'timeline.jsonl').read_text(), 'list delivery link')
                print('PASS real loopback synthetic list: app-like GET -> forward -> result ids/title hashes -> wire')
                with closing(HTTPConnection('127.0.0.1', relay.server_port, timeout=2)) as client:
                    client.request('POST', '/api/sessions', b'{}', headers)
                    held = trace.need('hold', channel='create', sid='C-sid')
                    relay.release()
                    require(json.loads(client.getresponse().read())['session']['id'] == 'C-sid', 'C response id')
                boundary = trace.need('wire', channel='create', xid=held['xid'])
                with closing(HTTPConnection('127.0.0.1', relay.server_port, timeout=2)) as client:
                    client.request('GET', '/api/sessions/C-sid', headers=headers)
                    snapshot = json.loads(client.getresponse().read())
                trace.need('wire', channel='snapshot', sid='C-sid')
                require(not create_consumption(trace.events, boundary, 'C-sid', 'Untitled'), 'wire alone is not consumption')
                with closing(HTTPConnection('127.0.0.1', relay.server_port, timeout=2)) as client:
                    client.request('GET', '/api/sessions/C-sid/events', headers={**headers, 'Last-Event-ID': snapshot['cursor']})
                    require(client.getresponse().status == 200, 'C subscription response')
                    require(create_consumption(trace.events, boundary, 'C-sid', 'Untitled'), 'C subscription not linked')
                require(snapshot['cursor'] not in (trace.out / 'timeline.jsonl').read_text(), 'raw cursor in timeline')
            print('PASS real loopback C host simulation: held POST -> snapshot -> cursor-linked events GET, digest only')
            with wire.Relay(upstream.server_port, trace, 'H') as held_relay:
                held_relay.target = 'accepted-sid'
                with closing(socket.create_connection(('127.0.0.1', held_relay.server_port), timeout=2)) as http:
                    body = json.dumps(dict(requestId='held-rid', text=FIRST)).encode()
                    http.sendall(f'POST /api/sessions/accepted-sid/prompt HTTP/1.1\r\nHost: 127.0.0.1:{held_relay.server_port}\r\nContent-Length: {len(body)}\r\n\r\n'.encode() + body)
                    trace.need('hold', channel='http', sid='accepted-sid', rid='held-rid')
                    with closing(socket.create_connection(('127.0.0.1', held_relay.server_port), timeout=2)) as sse:
                        sse.sendall(f'GET /api/sessions/accepted-sid/events HTTP/1.1\r\nHost: 127.0.0.1:{held_relay.server_port}\r\n\r\n'.encode())
                        trace.need('hold', channel='sse', sid='accepted-sid', rid='held-rid')
                        sse.shutdown(socket.SHUT_RDWR)
                    http.shutdown(socket.SHUT_RDWR)
                trace.need('closed', channel='http', sid='accepted-sid', rid='held-rid')
                trace.need('closed', channel='sse', sid='accepted-sid', rid='held-rid')
                require(not trace.find('wire', sid='accepted-sid', rid='held-rid'), 'held confirmation sent')
            print('PASS real HTTP/SSE hold -> client EOF -> no wire confirmation -> joined teardown')
            upstream.prompted, upstream.completed = Event(), Event()
            with wire.Relay(upstream.server_port, trace, 'S') as normal:
                normal.target = 'live-sid'
                def connection():
                    return closing(HTTPConnection('127.0.0.1', normal.server_port, timeout=3))
                with connection() as subscription, connection() as post, connection() as clear:
                    subscription.request('GET', '/api/sessions/live-sid/events', headers={**headers, 'Last-Event-ID': 'synthetic:0'})
                    sub = trace.need('request', path='/api/sessions/live-sid/events')
                    post.request('POST', '/api/sessions/live-sid/prompt', json.dumps(dict(requestId='live-rid', text=FIRST)), headers)
                    held = trace.need('hold', channel='http', sid='live-sid')
                    records = wire.frames(subscription.getresponse())
                    packet, receipt = next(records)
                    require(receipt == dict(type='bangent_prompt_taken', requestId='live-rid', started=True), 'missing live receipt')
                    trace.need('wire', channel='sse', sid='live-sid', rid='live-rid', xid=sub['xid'], packetHash=sha256(packet).hexdigest())
                    packet, start = next(records)
                    require(start == {'type': 'agent_start'}, 'missing upstream agent_start')
                    trace.need('wire', channel='lifecycle', sid='live-sid', recordType='agent_start', xid=sub['xid'],
                               packetHash=sha256(packet).hexdigest(), eventIdHash=digest('synthetic:2'))
                    clear.request('PUT', '/api/sessions/live-sid/draft', json.dumps(dict(draft='')), headers)
                    require(clear.getresponse().read() == b'{}' and not wire.select([post.sock], [], [], 0)[0],
                            'HTTP response available before client clear')
                    trace.need('wire', channel='draft', sid='live-sid', draft=digest(''))
                    normal.release()
                    require(json.loads(post.getresponse().read())['disposition'] == 'started', 'HTTP delivery failed')
                    trace.need('wire', channel='http', xid=held['xid'], sid='live-sid', rid='live-rid')
                    upstream.completed.set()
                    require(next(records)[1] == {'type': 'agent_settled'}, 'agent_settled missing')
                    trace.need('wire', channel='lifecycle', recordType='agent_settled', xid=sub['xid'])
                require('synthetic:2' not in (trace.out / 'timeline.jsonl').read_text(), 'raw lifecycle cursor exposed')
            print('PASS real loopback S host client read receipt/start -> PUT empty with HTTP unreadable -> HTTP delivered -> settled')
            with wire.Relay(upstream.server_port, trace, 'S') as disconnected:
                with closing(HTTPConnection('127.0.0.1', disconnected.server_port, timeout=2)) as post:
                    post.request('POST', '/api/sessions/disconnect/prompt', json.dumps(dict(requestId='disconnect', text=FIRST)), headers)
                    trace.need('hold', channel='http', rid='disconnect')
                trace.need('closed', channel='http', rid='disconnect', reason='client-eof')
                disconnected.release()
            require(not trace.find('wire', rid='disconnect'), 'HTTP sent to disconnected S client')
            print('PASS real loopback S disconnected client never classified as wire delivery')
            with wire.ModelGate(upstream.server_port, trace) as gate:
                gate.target = digest(FIRST)
                gate.identity = dict(sid='model-sid', rid='model-rid')
                with closing(HTTPConnection('127.0.0.1', gate.server_port, timeout=2)) as client:
                    client.request('POST', '/v1/chat/completions', json.dumps(dict(model='fake-1', messages=[dict(role='user', content=FIRST)])),
                                   {'Content-Type': 'application/json'})
                    response = client.getresponse()
                    computed = trace.need('model-computed', sid='model-sid', rid='model-rid')
                    require(computed['replyId'] == 'fake-reply-7', 'provider identity not observed')
                    gate.release()
                    require(response.status == 200 and b'[DONE]' in response.read(), 'model SSE terminator')
            require(not gate.thread.is_alive() and not gate.sockets and gate.fileno() == -1, 'model gate leaked')
            print('PASS ModelGate observed provider response identity -> release -> SSE DONE -> joined teardown')
        require(not ({thread.ident for thread in threads()} - initial), 'fixture thread leak')
        require(not trace.find('forward', sid='held-sid', rid='held-rid'), 'held request reached upstream')

        endpoint = f'tcp:{relay.server_port}'
        for failure_mode in ('none', 'journey', 'force-stop', 'remove', 'list', 'still-mapped'):
            calls, seen_error = [], None
            def fake_adb(*args):
                calls.append(args)
                if args == ('reverse', '--list'):
                    if ('reverse', '--remove', endpoint) not in calls or failure_mode == 'still-mapped':
                        return f'synthetic {endpoint} {endpoint}'
                    if failure_mode == 'list':
                        raise Expected()
                    return 'synthetic tcp:9 tcp:9'
                if (args[:3] == ('shell', 'am', 'force-stop') and failure_mode == 'force-stop'
                        or args[0:2] == ('reverse', '--remove') and failure_mode == 'remove'):
                    raise Expected()
                return ''
            with patch.object(wire, 'adb', fake_adb):
                try:
                    with wire.journey(relay):
                        if failure_mode == 'journey':
                            raise Expected()
                except (Expected, RuntimeError) as failure:
                    seen_error = failure
            require(bool(seen_error) == (failure_mode != 'none'), 'cleanup exit ' + failure_mode)
            require(calls[-2:] == [('reverse', '--remove', endpoint), ('reverse', '--list')], 'reverse post-check order')
            result = trace.find('reverse-removed', port=relay.server_port)[-1]
            expected = {'still-mapped': ['endpoint-still-mapped'], 'list': ['list:Expected'], 'remove': ['remove:Expected']}
            require(result['errors'] == expected.get(failure_mode, []) and
                    (result['mappings'] is None) == (failure_mode == 'list'), 'reverse diagnosis ' + failure_mode)
            print('PASS journey reverse removal and actual post-list on ' + failure_mode + ' (mocked adb)')


def handler_join_test():
    from first_wire import FixtureServer, Trace

    class Expected(Exception):
        pass

    class Handler(BaseHTTPRequestHandler):
        def handle(self):
            pass  # Connection closes before the request thread finishes its final work.

    for exceptional in (False, True):
        finishing, release = Event(), Event()
        handler = []
        joined = []
        patcher = None

        class Server(FixtureServer):
            def process_request_thread(self, *args):
                super().process_request_thread(*args)
                handler.append(current_thread())
                finishing.set()
                release.wait(10)

        with tempfile.TemporaryDirectory(prefix='first-threads-test-') as tmp:
            server = Server(Handler, 0, Trace(Path(tmp) / 'trace'))
            try:
                with server:
                    with closing(socket.create_connection(('127.0.0.1', server.server_port), timeout=2)):
                        require(finishing.wait(2) and not server.sockets, 'handler did not reach post-socket cleanup')
                    thread, = handler
                    require(thread.daemon and thread.is_alive(), 'expected live daemon handler')
                    real_join = thread.join

                    def join(*args, **kwargs):
                        require(thread.is_alive() and not release.is_set(), 'test handler finished before explicit join')
                        joined.append(thread)
                        release.set()
                        return real_join(*args, **kwargs)

                    # Keep the handler alive until teardown explicitly joins it.
                    patcher = patch.object(thread, 'join', join)
                    patcher.start()
                    if exceptional:
                        raise Expected()
            except Expected:
                require(exceptional, 'unexpected fixture exception')
            finally:
                release.set()
                if patcher is not None:
                    patcher.stop()
                for thread in handler:
                    thread.join(timeout=2)
            require(joined == handler and not any(t.is_alive() for t in handler)
                    and not server.thread.is_alive(), 'fixture returned before joining daemon handlers')
        print('PASS live daemon handler explicitly joined after socket cleanup: ' + ('exception' if exceptional else 'normal'))


def device_click_test():
    from first_wire import APP, MAIN, Device, Frame

    device = Device(None, None, None)
    waiting = Frame(b'<hierarchy/>')
    cases = (
        (('Connect',), ('Connect',), 0),
        (('Connect', '连接'), ('连接',), 0),
        (('Connect', '连接'), ('连接', 'Connect'), 1),
    )
    for choices, labels, expected in cases:
        root = ET.Element('hierarchy')
        for i, label in enumerate(labels):
            ET.SubElement(root, 'node', package=APP, enabled='true', bounds=f'[{i * 100},0][{i * 100 + 80},40]',
                          text=label if label == 'Connect' else '',
                          attrib={'content-desc': label if label == '连接' else ''})
        ready = Frame(ET.tostring(root))
        with (patch.object(device, 'diagnostic_frame', side_effect=[waiting, ready]),
              patch.object(device, 'foreground', return_value=MAIN),
              patch.object(device, 'tap') as tap):
            device.click(*choices)
            tap.assert_called_once_with(ready.nodes[expected])
        print(f'PASS synthetic Device.click: {labels!r} -> {labels[expected]} from the waited frame')


def page_and_failure_test():
    import first_wire as wire

    with tempfile.TemporaryDirectory(prefix='first-page-test-') as tmp:
        root = Path(tmp)
        for title in ('Harbor', 'Untitled', 'Unexpected'):
            trace = wire.Trace(root / title)
            device = wire.Device(trace.out, None, trace)
            raw = (f'<hierarchy><node package="{wire.APP}" text="{title}" content-desc=""/>'
                   f'<node package="{wire.APP}" text="" content-desc="Message Bangent…"/></hierarchy>').encode()
            trace('resume', channel='create', sid='new', xid='request')
            clock = [trace.start]

            def advance(_):
                clock[0] += 1
                if not trace.find('wire'):
                    trace('wire', channel='create', sid='new', xid='request')
                elif title != 'Unexpected' and not trace.find('snapshot'):
                    trace('request', source='android', method='GET', path='/api/sessions/new', xid='get')
                    trace('forward', sid='new', xid='get')
                    fields = dict(xid='get', sid='new', responseSid='new', titleHash=digest('Untitled'),
                                  draft=digest(''), cursorHash=digest('new:1'), receipts=[])
                    trace('snapshot', status=200, **fields)
                    trace('wire', channel='snapshot', **fields)
                    trace('request', source='android', method='GET', path='/api/sessions/new/events', xid='sub',
                          lastEventIdHash=fields['cursorHash'])
                    trace('forward', sid='new', xid='sub')

            def after_capture():
                require(bool(trace.find('wire', channel='create')), 'captured before actual wire')
                clock[0] += 1
                return wire.Frame(raw)

            with (patch.object(device, 'see', side_effect=AssertionError('must not wait for a success page')),
                  patch.object(device, 'diagnostic_frame', side_effect=after_capture),
                  patch.object(wire, 'acquire', side_effect=lambda channel: png() if channel == 'business-pixels' else ''),
                  patch.object(device, 'foreground', return_value=MAIN),
                  patch.object(wire, 'monotonic', side_effect=lambda: clock[0]), patch.object(wire, 'sleep', side_effect=advance),
                  patch.object(wire, 'adb', side_effect=lambda *args, **kw: png() if kw.get('binary') else '')):
                device.late_create_page('new', 'request', 'seed', 'Harbor', 'Untitled')
            expected = {'Harbor': ('seed', 'seed'), 'Untitled': ('created', 'new'), 'Unexpected': ('unknown-chat', None)}[title]
            for label in LATE_FRAMES:
                observed, = trace.find('late-create-page', name=label)
                item, = trace.find('frame', name=label)
                require((observed['page'], observed['displayedSid']) == expected and
                        observed['boundarySeq'] < item['seq'] == observed['frameSeq'] and
                        (trace.out / item['xml']).read_bytes() == raw and (trace.out / item['filename']).read_bytes() == png(),
                        'actual late-create capture')
            if title != 'Unexpected':
                require(trace.find('frame')[0]['seq'] < trace.find('forward', xid='sub')[0]['seq']
                        < trace.find('capture-start')[1]['seq'], 'did not wait for consumption before both samples')
            print(f'PASS synthetic actual {title} page recorded before and after consumption wait, raw PNG/XML retained')

        for outcome in ('old', 'empty', 'missing-editor', 'never-loaded'):
            trace = wire.Trace(root / (outcome + '-H'))
            device = wire.Device(trace.out, None, trace)
            pending = wire.Frame(b'<hierarchy/>')
            text = FIRST if outcome == 'old' else ''
            field = '' if outcome == 'missing-editor' else f'<node package="{wire.APP}" text="{text}" content-desc="" class="android.widget.EditText"/>'
            raw = (f'<hierarchy><node package="{wire.APP}" text="ack: {FIRST}" content-desc=""/>{field}</hierarchy>').encode()
            samples = [pending] * 3 if outcome == 'never-loaded' else [pending, wire.Frame(raw)]
            with (patch.object(device, 'see', side_effect=AssertionError('must not preselect editor state')),
                  patch.object(device, 'diagnostic_frame', side_effect=samples), patch.object(device, 'foreground', return_value=MAIN),
                  patch.object(wire, 'acquire', side_effect=lambda channel: png() if channel == 'business-pixels' else ''),
                  patch.object(wire, 'adb', side_effect=lambda *args, **kw: png() if kw.get('binary') else '4321')):
                device.observe_reply('H-return-to-submitted-chat')
            retained = trace.find('frame')
            require(len(retained) == len(samples) and all((trace.out / item['xml']).read_bytes() == sample.xml
                    and (trace.out / item['filename']).read_bytes() == png() and item['pid'] == '4321'
                    for item, sample in zip(retained, samples)), 'first loaded frame or loading observations lost')
            print(f'PASS mocked H capture retains loading and first observed reply regardless of editor: {outcome}')

        for title, previous, expected_backs in (('seed', 'New chat', 1), ('created', 'Harbor', 2)):
            trace = wire.Trace(root / ('pop-' + title))
            device = wire.Device(trace.out, None, trace)
            def screen(text):
                return wire.Frame(f'<hierarchy><node package="{wire.APP}" text="{text}"/></hierarchy>'.encode())
            with (patch.object(device, 'back_icon') as back,
                  patch.object(device, 'snap', side_effect=[screen(previous), screen('New chat'), screen('Harbor')]) as snap,
                  patch.object(device, 'open_seed') as reopen):
                device.reopen_after_create(screen(title), {'foreground': 'app'}, 'Harbor', 'en')
                require(back.call_count == expected_backs and [args[0][0] for args in snap.call_args_list]
                        == ['C-first-back', 'C-returned-to-list', 'C-seed-draft-restored'], 'unexpected Back journey')
                reopen.assert_called_once_with('Harbor')
            print(f'PASS simulated {title} page pops {expected_backs} chat(s) before fresh seed reopen')

        @contextmanager
        def backend(*_):
            class Control:
                port = 9
                def seed(self, trace):
                    trace('seed', sid='seed', title='Harbor', rid='rid')
                    return 'seed', 'Harbor'
            yield Control(), None, None

        @contextmanager
        def journey(relay):
            try:
                yield
            finally:
                relay.trace('test-teardown')

        for failure_mode in ('journey-crash', 'xml-unavailable', 'capture-throws'):
            evidence = root / failure_mode
            evidence.mkdir()
            with (patch.object(wire, 'backend', backend), patch.object(wire, 'journey', journey),
                  patch.object(wire, 'LoginWindow'), patch.object(wire, 'launch'),
                  patch.object(wire, 'adb', side_effect=lambda *a, **kw: png() if kw else ''),
                  patch.object(wire, 'acquire', side_effect=lambda channel: png() if channel == 'business-pixels' else '') as acquire,
                  patch.object(wire.Device, 'foreground', return_value=MAIN),
                  patch.object(wire.Device, 'diagnostic_frame', return_value=None if failure_mode == 'xml-unavailable' else wire.Frame(raw)),
                  patch.object(wire, 'run_journey', side_effect=ValueError('original failure'))):
                with (patch.object(wire.Device, 'capture_page', side_effect=OSError('capture failed'))
                      if failure_mode == 'capture-throws' else nullcontext()):
                    try:
                        wire.case('en-C', None, evidence)
                    except ValueError as failure:
                        require(str(failure) == 'original failure', 'lost original exception')
                    else:
                        raise AssertionError('lost failure exit')
            directory = evidence / 'en-C'
            events = [json.loads(row) for row in (directory / 'timeline.jsonl').read_text().splitlines()]
            require(events[-1]['event'] == 'probe-failed' and events[-1]['errorType'] == 'ValueError'
                    and all(row['seq'] == i for i, row in enumerate(events))
                    and [row['ms'] for row in events] == sorted(row['ms'] for row in events)
                    and any(row['event'] == 'test-teardown' for row in events), 'exception timeline/cleanup')
            if failure_mode == 'capture-throws':
                require(any(row['event'] == 'failure-capture-error' for row in events), 'diagnostic lost')
            elif failure_mode == 'xml-unavailable':
                require([call.args[0] for call in acquire.call_args_list] == ['device-preflight']
                        and any(row['event'] == 'probe-unresolved' for row in events), 'pixel fallback after XML failure')
            else:
                item = next(row for row in events if row['event'] == 'frame' and row['name'] == 'probe-failure')
                require((directory / item['filename']).read_bytes() == png(), 'lost failure png')
                require((directory / item['xml']).read_bytes() == raw, 'lost failure xml')
            print(f'PASS {failure_mode}: original error and ordered timeline retained; available UI evidence survives')


def session_file_test():
    from first_wire import session_file_evidence

    with tempfile.TemporaryDirectory(prefix='first-file-test-') as tmp:
        root = Path(tmp)
        directory = root / 'pi/sessions/test-cwd'
        directory.mkdir(parents=True)
        file = directory / 'test.jsonl'
        db, api = dict(prompted=0), dict(host='running', running=False, receipts=[], messages=[])
        record = dict(db=db, api=api)
        require(session_file_evidence(root, None, record)['sessionFile'] == dict(status='unallocated'), 'null path')
        result = session_file_evidence(root, str(file), record)
        require(result == dict(sessionFile=dict(status='allocated-not-written', path='sessions/test-cwd/test.jsonl'),
                               sessionEntries=[]), 'legally allocated file not written')

        def reject(path, proof, expected):
            try:
                session_file_evidence(root, path, proof)
            except RuntimeError as failure:
                require(str(failure) == expected, str(failure))
            else:
                raise AssertionError('unexpectedly accepted session file evidence')

        outside = root / 'outside.jsonl'
        outside.write_text('{"type":"session","id":"outside"}\n')
        link = directory / 'link.jsonl'
        link.symlink_to(outside)
        dangling = directory / 'dangling.jsonl'
        dangling.symlink_to(root / 'no-such-file.jsonl')
        for path in (outside, root / 'absent.jsonl', link, dangling, directory / 'nested/missing.jsonl',
                     directory / '../test-cwd/test.jsonl', Path('pi/sessions/test-cwd/test.jsonl')):
            reject(str(path), record, 'session-file-location')
        file.mkdir()
        reject(str(file), record, 'session-file-location')
        file.rmdir()
        for contrary in (dict(db=dict(prompted=1)), dict(api=dict(api, host='exited')),
                         dict(api=dict(api, running=True)), dict(api=dict(api, receipts=['rid'])),
                         dict(api=dict(api, messages=[['user', digest(FIRST)]])), dict(api={})):
            reject(str(file), record | contrary, 'session-file-missing-with-prompt-evidence')
            reject(None, record | contrary, 'session-file-missing-with-prompt-evidence')
        file.write_text('')
        reject(str(file), record, 'session-file-invalid')
        file.write_text('{"type":"message"}\n')
        reject(str(file), record, 'session-file-invalid')
        print('PASS inventory file audit: null and contained ENOENT before prompt only; rejects escapes, symlinks, bad parent/type, corrupt and accepted/missing evidence')


def diagnostics_test():
    from first_diagnostics import FAKE_KEY, FIXTURE_LOGIN, REDACTED, save_stream

    env_secret, agent_token, bearer, cookie, url_password = [uuid4().hex + '/+' for _ in range(5)]
    # Distinct names force syntax-based redaction for headers and the URL.
    env = os.environ | dict(QA_TEST_SECRET=env_secret, QA_TEST_AUTHZ=bearer,
                            QA_TEST_SESSION=cookie, QA_TEST_URL=url_password)
    program = '''
import os
from urllib.parse import quote
print('backend: ' + quote(os.environ['QA_TEST_SECRET'], safe=''))
print('Authorization: Bearer ' + os.environ['QA_TEST_AUTHZ'])
print('Set-Cookie: session=' + os.environ['QA_TEST_SESSION'])
print('registry: https://test:' + quote(os.environ['QA_TEST_URL'], safe='') + '@example.test/path')
raise RuntimeError('agent-start: ' + os.environ['QA_TEST_SECRET'])
'''
    with tempfile.TemporaryDirectory(prefix='first-diagnostics-test-') as tmp:
        directory = Path(tmp)
        redactor = Path(__file__).with_name('first_diagnostics.py')
        run = subprocess.run([sys.executable, '-B', str(redactor), tmp, 'canary', sys.executable, '-B', '-c', program],
                             env=env, capture_output=True, text=True, check=False)
        require(run.returncode == 1 and json.loads((directory / 'canary.json').read_text())['exit'] == 1,
                'lost subprocess failure status')
        stdout = (directory / 'canary.stdout.log').read_text()
        stderr = (directory / 'canary.stderr.log').read_text()
        require(stdout.count(REDACTED) == 4 and 'example.test/path' in stdout
                and 'Traceback' in stderr and 'RuntimeError: agent-start: ' + REDACTED in stderr,
                'lost stream, redaction markers or Python exception')
        with tempfile.TemporaryFile() as raw:
            raw.write(('agent startup: ' + agent_token + ' ' + FAKE_KEY + ' ' + ' '.join(FIXTURE_LOGIN.values())).encode())
            save_stream(raw, directory / 'backend.log', [agent_token])
        retained = run.stdout + run.stderr + ''.join(p.read_text() for p in directory.iterdir())
        for secret in (env_secret, agent_token, bearer, cookie, url_password, FAKE_KEY, *FIXTURE_LOGIN.values()):
            require(secret not in retained and quote(secret, safe='') not in retained, 'raw secret in retained diagnostics')
    print('PASS stdout/stderr, Python traceback, status, backend log and generated secret redaction')
