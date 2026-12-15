"""Private host bridge for the independent API 35 S instrumentation APK."""
from contextlib import contextmanager
from hashlib import sha256
import json
from pathlib import Path
import re
import socket
import subprocess

from first_check import APP, MAIN, FIRST, OTHER, digest, read_source, source_manifest
from first_diagnostics import FIXTURE_LOGIN


COMPONENT = APP + '.test/dev.bangent.r23.Controls'
STEPS = ('start', 'connect', 'sign-in', 'settings', 'language', 'chats', 'language-and-seed', 'new', 'enter-first',
         'S-before-send', 'send', 'S-running', 'S-in-place-reply', 'leave', 'open-seed', 'enter-other',
         'S-other-chat-new-draft', 'dismiss', 'keyboard-dismissed', 'back', 'restore-seed',
         'S-other-chat-draft-restored', 'return', 'S-normal-reply-list', 'reopen', 'S-normal-reply', 'finish')
REPLIES = ('S-in-place-reply', 'S-normal-reply')
LISTS = ('settings', 'new', 'open-seed', 'restore-seed', 'reopen', 'language-and-seed', 'S-normal-reply-list')
TOUCHES = ('settings', 'language', 'chats', 'new', 'enter-first', 'enter-other', 'send', 'leave', 'open-seed',
           'back', 'restore-seed', 'return', 'reopen')


def require(ok):
    if not ok:
        raise RuntimeError('controls-unproven')


def adb(*args, timeout=15):
    result = subprocess.run(['adb', *args], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout)
    require(result.returncode == 0)
    return result.stdout.decode('ascii').strip()


def installed(package, expected):
    raw = adb('shell', 'pm', 'path', package)
    path = re.fullmatch(r'package:(/data/app/[A-Za-z0-9_/~.=+\-]+/base\.apk)', raw)
    require(path)
    actual = adb('shell', 'toybox', 'sha256sum', path[1]).split()[0]
    require(actual == expected)
    return actual


def preflight():
    serial = adb('get-serialno')
    require(re.fullmatch(r'emulator-\d+', serial) and Path('/dev/kvm').is_char_device()
            and adb('shell', 'getprop', 'ro.build.version.sdk') == '35'
            and adb('shell', 'getprop', 'ro.product.cpu.abi') == 'x86_64')
    return serial


def install(checkout, controls, out, qa):
    serial = preflight()
    product = checkout / 'apps/android/app/build/outputs/apk/debug/app-debug.apk'
    test = controls / 'controls.apk'
    source, build = read_source(out / 'source.tsv'), read_source(controls / 'controls.tsv')
    manifest = source_manifest(qa)
    expected, second = (sha256(p.read_bytes()).hexdigest() for p in (product, test))
    tree = subprocess.check_output(['git', '--no-replace-objects', 'rev-parse', qa + ':apps/android/first-controls'], text=True).strip()
    require(manifest.items() <= source.items() and manifest.items() <= build.items() and source.get('verified-pristine') == 'true'
            and re.fullmatch('[a-f0-9]{64}', source.get('archive-sha256', '')) and expected != second
            and expected == source.get('debug-apk-sha256') == build.get('debug-apk-sha256')
            and second == build.get('controls-apk-sha256') and tree == build.get('controls-tree')
            and re.fullmatch('[a-f0-9]{64}', build.get('debug-certificate-sha256', '')))
    for apk in (product, test):
        require(adb('install', '-t', str(apk), timeout=90).splitlines()[-1] == 'Success')
    actual = installed(APP, expected)
    probe = installed(APP + '.test', second)
    require(adb('shell', 'pm', 'clear', APP) == 'Success')
    evidence = dict(serial=serial, sdk=35, abi='x86_64', kvm=True, package=APP, apkSha256=expected,
                    deviceSha256=actual, runner=COMPONENT, controlsSha256=second, deviceControlsSha256=probe,
                    controlsTree=tree, certificateSha256=build['debug-certificate-sha256'])
    with (out / 'installed.json').open('x') as f:
        print(json.dumps(evidence), file=f)
    return evidence


def validate(op, sample):
    require(isinstance(sample, dict))
    keys = {'width', 'height', 'ime', 'boxes'}
    boxes = sample.get('boxes')
    require(isinstance(boxes, dict) and type(sample.get('ime')) is bool)
    require(all(type(sample.get(k)) is int and 0 < sample[k] <= max_dim
                for k, max_dim in [('width', 1080), ('height', 2400)]))
    for bounds in boxes.values():
        require(isinstance(bounds, list) and len(bounds) == 4 and all(type(x) is int for x in bounds)
                and 0 <= bounds[0] < bounds[2] <= sample['width'] and 0 <= bounds[1] < bounds[3] <= sample['height'])
    roles = {'touch'} if op in TOUCHES else set()
    if op in LISTS:
        roles |= {'list', 'new', 'row', 'marker'}
        row, marker = boxes['row'], boxes['marker']
        require(row[0] <= marker[0] < marker[2] <= row[2] and row[1] <= marker[1] < marker[3] <= row[3])
        if op in ('open-seed', 'restore-seed', 'reopen', 'new'):
            require(boxes['touch'] == boxes['new' if op == 'new' else 'row'])
    elif op not in ('language', 'chats'):
        roles |= {'back', 'editor'}
        if op not in ('S-running', 'S-in-place-reply', 'leave'):
            roles.add('title')
        if op in ('enter-first', 'enter-other'):
            require(boxes.get('touch') == boxes['editor'])
        else:
            keys.add('draft')
            require(sample.get('draft') in ('empty', 'first', 'other', 'unmatched'))
            if op in ('send', 'S-before-send'):
                roles.add('send')
                if op == 'send':
                    require(boxes['touch'] == boxes['send'] and sample['draft'] == 'first')
            else:
                keys |= {'reply', 'stop'}
                require(type(sample.get('reply')) is bool and type(sample.get('stop')) is bool)
                roles.add('thread')
                if sample['reply']:
                    roles |= {'reply', 'user', 'copy'}
                if sample['stop']:
                    roles.add('stop')
                if op == 'S-running':
                    roles.add('running')
                if op in ('back', 'return', 'leave'):
                    require(boxes['touch'] == boxes['back'])
                if op in ('dismiss', 'keyboard-dismissed'):
                    require(sample['ime'] == (op == 'dismiss'))
    require(set(boxes) == roles and set(sample) == keys)


def unique_pairs(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


class Channel:
    def __init__(self, stream, attempt):
        self.stream, self.attempt = stream, attempt
        self.pid = None
        self.time = self.seq = self.step = self.retry = 0

    def call(self, op, **fields):
        base = STEPS[self.step]
        require(op == (base if not self.retry else f'{base}-retry-{self.retry}'))
        identity = dict(attempt=self.attempt, seq=self.seq, op=op)
        if self.seq:
            self.stream.write(json.dumps(dict(**identity, **fields)).encode() + b'\n')
            self.stream.flush()
        line = self.stream.readline(2048)
        require(line.endswith(b'\n'))
        packet = json.loads(line, object_pairs_hook=unique_pairs)
        has_sample = op not in ('start', 'connect', 'sign-in', 'finish')
        require(isinstance(packet, dict) and set(packet) == set(identity) | {'pid', 'time'} | ({'sample'} if has_sample else set())
                and identity.items() <= packet.items() and all(type(packet[k]) is int for k in ('pid', 'seq', 'time'))
                and 0 < packet['pid'] < 10**8 and self.pid in (None, packet['pid']) and packet['time'] >= self.time)
        self.pid, self.time = packet['pid'], packet['time']
        sample = packet.get('sample')
        if has_sample:
            validate(base, sample)
        self.seq += 1
        if base in REPLIES and not sample['reply']:
            self.retry += 1
            require(self.retry <= 2)
        else:
            self.step += 1
            self.retry = 0
        return sample


class Controls:
    """Only the en-S/zh-S surface of run_journey. No legacy device fallbacks."""

    def __init__(self, relay, channel, seed):
        self.relay, self.trace, self.channel, self.seed = relay, relay.trace, channel, seed
        self.back_count = 0
        self.opens = 0

    def call(self, op, **payload):
        require(not self.trace.find('probe-unresolved') and not self.trace.find('unauthorized'))
        observe = op.startswith('S-') or op in ('language-and-seed', 'keyboard-dismissed')
        if observe:
            self.trace('capture-start', name=op)
        if op in ('connect', 'sign-in'):
            self.trace('startup-action', name=op)
        sample = self.channel.call(op, **payload)
        require(not self.trace.find('probe-unresolved') and not self.trace.find('unauthorized'))
        if sample is not None:
            if observe:
                self.trace('frame', name=op, pid=str(self.channel.pid), activity=MAIN, foreground='app',
                           keyboard=sample['ime'], controls=sample, controlSeq=self.channel.seq - 1)
            else:
                self.trace('control-action', name=op, controlSeq=self.channel.seq - 1, controls=sample)
        return sample

    def prepare_language(self, lang):
        require(lang in ('en', 'zh'))
        self.call('connect', relay=self.relay.server_port, language=lang, seed=self.seed['title'], seedId=self.seed['sid'])
        self.call('sign-in', **FIXTURE_LOGIN)
        for op in ('settings', 'language', 'chats'):
            self.call(op)

    def snap(self, name):
        return self.call(name)

    def click(self, label, fallback, before_tap=None):
        if before_tap:
            before_tap()
        self.call({('New chat', '新对话'): 'new', ('Back', '返回'): 'leave'}[label, fallback])

    def chat(self, title):
        require(title == 'Untitled')

    def enter(self, value):
        if value == FIRST:
            require(self.relay.target and self.relay.target != self.seed['sid'])
            self.call('enter-first', id=self.relay.target)
        else:
            require(value == OTHER)
            self.call('enter-other')

    def wait_draft(self, api, sid, text):
        from first_wire import Device
        Device.wait_draft(self, api, sid, text)

    def send(self):
        self.trace('send-touch-start')
        self.call('send')
        self.trace('physical-send-tap')

    def observe_reply(self, name):
        for i in range(3):
            if self.snap(name if not i else f'{name}-retry-{i}')['reply']:
                return
        raise RuntimeError('controls-no-reply')

    def open_seed(self, title):
        require(title == self.seed['title'])
        self.call(('open-seed', 'restore-seed')[self.opens])
        self.opens += 1

    def keyboard_back(self, text):
        require(text == OTHER)
        self.call('dismiss')
        self.snap('keyboard-dismissed')
        self.trace('system-back', phase='ime-dismissal', result='keyboard-dismissed', foreground='app',
                   keyboardAfter=False, draft=digest(OTHER), page='chat')

    def back_icon(self):
        self.call(('back', 'return')[self.back_count])
        self.back_count += 1

    def reopen_reply(self, title, name):
        require(title == FIRST and name == 'S-normal-reply')
        self.snap(name + '-list')
        self.trace('reopen-touch', name=name, titleHash=digest(FIRST))
        self.call('reopen')
        self.observe_reply(name)


@contextmanager
def session(relay, seed, proof):
    require(relay.kind == 'S' and preflight() == proof['serial'] and proof['runner'] == COMPONENT)
    installed(APP, proof['apkSha256'])
    installed(APP + '.test', proof['controlsSha256'])
    trace = relay.trace
    attempt = relay.login.scope['attempt']
    require(re.fullmatch('[a-f0-9]{32}', attempt))
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        listener.listen(1)
        listener.settimeout(30)
        port = listener.getsockname()[1]
        endpoint = 'tcp:' + str(port)
        adb('reverse', '--no-rebind', endpoint, endpoint)
        try:
            require(any(r.split()[-2:] == [endpoint, endpoint] for r in adb('reverse', '--list').splitlines()))
            trace('startup-command', name='clear')
            require(adb('shell', 'pm', 'clear', APP) == 'Success')
            trace('startup-result', name='clear', result='ok')
            trace('startup-command', name='start')
            cmd = ['adb', 'shell', 'am', 'instrument', '-w', '-e', 'port', str(port), '-e', 'attempt', attempt, COMPONENT]
            process = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                with listener.accept()[0] as connection:
                    connection.settimeout(30)
                    with connection.makefile('rwb') as stream:
                        channel = Channel(stream, attempt)
                        channel.call('start')
                        require(adb('shell', 'pidof', APP) == str(channel.pid) and process.poll() is None)
                        trace('startup-result', name='start', result='ok', pid=str(channel.pid))
                        device = Controls(relay, channel, seed)
                        yield device
                        require(adb('shell', 'pidof', APP) == str(channel.pid) and process.poll() is None)
                        device.call('finish')
                        require(channel.step == len(STEPS) and not stream.read(1))
                require(process.wait(timeout=15) == 0)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=5)
        finally:
            adb('reverse', '--remove', endpoint)
            require(all(endpoint not in r.split()[-2:] for r in adb('reverse', '--list').splitlines()))
            trace('controls-removed', port=port)
