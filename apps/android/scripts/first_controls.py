"""Private host bridge for the independent API 35 instrumentation APK."""
from contextlib import contextmanager
from dataclasses import dataclass
from io import BytesIO
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import tarfile
from uuid import UUID

from first_check import (APP, MAIN, FIRST, OTHER, FRESH, LATE_FRAMES,
                         digest, matches, ordered, read_source, single, source_manifest, startup_proven)
from first_diagnostics import FIXTURE_LOGIN


COMPONENT = APP + '.test/dev.bangent.r23.Controls'
CASES = tuple(language + '-' + kind for language in ('en', 'zh') for kind in ('S', 'H', 'D', 'I', 'C', 'CB'))
RETURNS = {'H-return-to-submitted-chat': 'reopen-first', 'H-second-return': 'reopen-second',
           'H-new-draft-after-reopen': 'reopen-fresh'}
CREATE = ('start', 'connect', 'sign-in', 'settings', 'language', 'chats', 'language-and-seed', 'new')
START = CREATE + ('enter-first',)
COMPETING = CREATE + ('open-pending', 'enter-other', 'C-competing-chat-before-create-return', 'dismiss',
                      'keyboard-dismissed', 'C-competing-chat-ime-hidden', *LATE_FRAMES, 'late-back', 'C-first-back')
PENDING_BACK = CREATE + ('system-back', 'C-system-back-pending', 'C-foreground')
CREATE_TAIL = ('C-returned-to-list', 'restore-seed', 'C-seed-draft-restored', 'finish')
BACK_TAIL = ('C-returned-to-list', 'open-seed', 'enter-other', 'C-after-reopen-seed-draft', 'dismiss',
             'keyboard-dismissed', 'back', 'restore-seed', 'C-seed-draft-restored', 'finish')
PENDING_LIST = ('system-back', 'C-system-back-pending', 'open-pending')
STACK = ('C-first-back', 'C-foreground')
CREATE_CHAT = (*LATE_FRAMES, *STACK, 'late-back', 'cb-back')
D_START = START + ('D-unsent-first-letter', 'dismiss-first', 'D-first-keyboard-dismissed', 'back-first',
                   'D-list-ready', 'D-list-after-return')
D_TAIL = ('enter-other', 'D-existing-chat-new-draft', 'dismiss', 'keyboard-dismissed', 'back',
          'restore-seed', 'D-existing-draft-after-reopen', 'finish')
D_ABSENT = D_START + ('open-after-absent',) + D_TAIL
D_LIST = ('D-list-ready', 'D-list-after-return', 'reopen-draft', 'open-after-absent')
D_EDITOR = ('D-unsent-first-letter', 'dismiss-first', 'D-first-keyboard-dismissed', 'back-first',
            'D-first-draft-reopened', 'back-unsent')
STEPS = {
    'C': COMPETING + CREATE_TAIL,
    'CB': PENDING_BACK + BACK_TAIL,
    'D': D_START + ('reopen-draft', 'D-first-draft-reopened', 'back-unsent', 'open-seed') + D_TAIL,
    'I': START + ('I-before-send', 'send', 'I-request-withheld-before-leave', 'leave-interrupted',
                  'open-seed', 'enter-other', 'I-next-chat-draft', 'dismiss', 'keyboard-dismissed', 'back',
                  'restore-seed', 'I-seed-new-draft-restored', 'finish'),
    'S': START + ('S-before-send', 'send', 'S-running', 'S-in-place-reply', 'leave', 'open-seed', 'enter-other',
                  'S-other-chat-new-draft', 'dismiss', 'keyboard-dismissed', 'back', 'restore-seed',
                  'S-other-chat-draft-restored', 'return', 'S-normal-reply-list', 'reopen', 'S-normal-reply', 'finish'),
    'H': START + ('H-before-send', 'send', 'H-both-confirmations-withheld', 'leave-held', 'open-seed', 'enter-other',
                  'H-other-chat-new-draft', 'dismiss', 'keyboard-dismissed', 'back', 'restore-seed',
                  'H-other-chat-draft-restored', 'return', 'H-return-to-submitted-chat-list', 'reopen-first',
                  'H-return-to-submitted-chat', 'back-again', 'H-second-return-list', 'reopen-second', 'H-second-return',
                  'replace', 'H-new-draft-after-return', 'dismiss-fresh', 'fresh-keyboard-dismissed', 'back-fresh',
                  'H-new-draft-after-reopen-list', 'reopen-fresh', 'H-new-draft-after-reopen', 'finish'),
}
TARGET_LISTS = ('S-normal-reply-list', *(name + '-list' for name in RETURNS))
ROW_TAPS = ('open-seed', 'open-pending', 'restore-seed', 'reopen', *RETURNS.values())
LISTS = ('settings', 'new', 'language-and-seed', 'C-returned-to-list', *PENDING_LIST, *TARGET_LISTS, *ROW_TAPS, *D_LIST)
BACKS = ('back', 'return', 'back-again', 'back-fresh', 'late-back', 'cb-back')
EDITS = ('enter-first', 'enter-other', 'replace')
TOUCHES = ('settings', 'language', 'chats', 'new', 'send', 'leave', 'leave-held', 'leave-interrupted',
           'back-first', 'back-unsent', 'reopen-draft', 'open-after-absent', *EDITS, *BACKS, *ROW_TAPS)


def observation(op):
    return op.startswith(('S-', 'H-', 'D-', 'I-', 'C-')) or op in ('language-and-seed', 'keyboard-dismissed', 'fresh-keyboard-dismissed')


def route(steps, op, sample):
    if op == 'D-list-after-return' and sample['draftRow'] == 'absent':
        return D_ABSENT
    if op == 'C-first-back' and 'list' not in sample['boxes']:
        return COMPETING + ('back',) + CREATE_TAIL
    if op == 'C-foreground' and 'list' not in sample['boxes']:
        return PENDING_BACK + ('cb-back',) + BACK_TAIL
    return steps


def foreground(sample):
    return {'activity': None, 'foreground': 'other'} if sample.get('stopped') else {'activity': MAIN, 'foreground': 'app'}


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


def build_proof(checkout, controls, out, qa):
    product = checkout / 'apps/android/app/build/outputs/apk/debug/app-debug.apk'
    test = controls / 'controls.apk'
    source, build = read_source(out / 'source.tsv'), read_source(controls / 'controls.tsv')
    manifest = source_manifest(qa)
    expected, second = (sha256(p.read_bytes()).hexdigest() for p in (product, test))
    tree = subprocess.check_output(['git', '--no-replace-objects', 'rev-parse', qa + ':apps/android/first-controls'], text=True).strip()
    run = os.environ.get('GITHUB_RUN_ID', 'local')
    require(re.fullmatch('local|[0-9]+', run) and re.fullmatch(run + '-[0-9a-f]{32}', source.get('batch', '')))
    fields = {'batch', 'debug-apk-sha256', 'controls-tree', 'controls-apk-sha256', 'debug-certificate-sha256'}
    require(set(build) == manifest.keys() | fields and build.items() <= source.items()
            and set(source) == build.keys() | {'archive-sha256', 'verified-pristine', 'bun', 'pi-sdk'}
            and re.fullmatch(r'1\.4\.5\+[0-9a-f]+', source['bun']) and source['pi-sdk'] == '1.7.0')
    require(manifest.items() <= source.items() and manifest.items() <= build.items() and source.get('verified-pristine') == 'true'
            and re.fullmatch('[a-f0-9]{64}', source.get('archive-sha256', '')) and expected != second
            and expected == source.get('debug-apk-sha256') == build.get('debug-apk-sha256')
            and second == build.get('controls-apk-sha256') and tree == build.get('controls-tree')
            and re.fullmatch('[a-f0-9]{64}', build.get('debug-certificate-sha256', '')))
    require(all(source.get(key) == build[key] for key in ('controls-tree', 'controls-apk-sha256', 'debug-certificate-sha256')))
    archive = subprocess.check_output(['git', '--no-replace-objects', 'archive', manifest['candidate']])
    require(sha256(archive).hexdigest() == source['archive-sha256'])
    with tarfile.open(fileobj=BytesIO(archive)) as tar:
        for item in tar:
            if item.isfile():
                path = checkout / item.name
                require(not path.is_symlink() and path.read_bytes() == tar.extractfile(item).read())
    return source


def idle(serial):
    require(preflight() == serial and not adb('reverse', '--list'))
    for package in (APP, APP + '.test'):
        require(adb('shell', f'pidof {package}; echo $?') == '1')


def install(checkout, controls, out, source):
    ready = out.parent / 'first-ready'
    require(not ready.is_symlink() and ready.read_bytes() == (sha256((out / 'source.tsv').read_bytes()).hexdigest() + '\n').encode())
    ready.unlink()
    serial = preflight()
    idle(serial)
    require(not adb('shell', 'pm', 'list', 'packages', APP))
    expected, second = source['debug-apk-sha256'], source['controls-apk-sha256']
    product = checkout / 'apps/android/app/build/outputs/apk/debug/app-debug.apk'
    test = controls / 'controls.apk'
    for apk in (product, test):
        require(adb('install', '-t', str(apk), timeout=90).splitlines()[-1] == 'Success')
    actual = installed(APP, expected)
    probe = installed(APP + '.test', second)
    require(adb('shell', 'pm', 'clear', APP) == 'Success')
    evidence = dict(batch=source['batch'], serial=serial, sdk=35, abi='x86_64', kvm=True, package=APP, apkSha256=expected,
                    deviceSha256=actual, runner=COMPONENT, controlsSha256=second, deviceControlsSha256=probe,
                    controlsTree=source['controls-tree'], certificateSha256=source['debug-certificate-sha256'])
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
    if op == 'C-system-back-pending' and 'stopped' in sample:
        require(set(sample) == keys | {'stopped'} and sample['stopped'] is True and not boxes and not sample['ime'])
        return
    if op in CREATE_CHAT or op in PENDING_LIST or op == 'C-returned-to-list':
        require(not sample['ime'])
    if op in LISTS or (op in STACK and 'list' in boxes):
        if op in PENDING_LIST:
            require(sample['creating'] is True)
            keys.add('creating')
        keys.add('row')
        require(str(UUID(sample['row'])) == sample['row'])
        if op != 'settings':
            keys.add('language')
            require(sample['language'] in ('en', 'zh'))
        roles |= {'list', 'new', 'row', 'marker'}
        row, marker = boxes['row'], boxes['marker']
        require(row[0] <= marker[0] < marker[2] <= row[2] and row[1] <= marker[1] < marker[3] <= row[3])
        if op in D_LIST:
            roles |= {'scope', 'search'}
            keys.add('draftRow')
            require(not sample['ime'] and boxes['search'][3] <= boxes['scope'][1]
                    and boxes['scope'][3] <= boxes['list'][1] and row[3] <= boxes['new'][1])
            target = sample['draftRow']
            if target == 'absent':
                require(op != 'reopen-draft')
                if op == 'open-after-absent':
                    require(boxes['touch'] == row)
            else:
                roles |= {'target', 'targetMarker'}
                hit = boxes['target']
                require(op != 'open-after-absent' and str(UUID(target)) == target and target != sample['row']
                        and inside(boxes['targetMarker'], hit) and inside(hit, boxes['list'])
                        and (hit[3] <= row[1] or row[3] <= hit[1]) and hit[3] <= boxes['new'][1])
                if op == 'reopen-draft':
                    require(boxes['touch'] == hit)
        if op in ROW_TAPS or op == 'new':
            require(boxes['touch'] == boxes['new' if op == 'new' else 'row'])
    elif op not in ('language', 'chats'):
        roles |= {'back', 'editor'}
        if op not in ('S-running', 'S-in-place-reply', 'leave'):
            roles.add('title')
        if op in EDITS:
            require(boxes.get('touch') == boxes['editor'])
        else:
            keys.add('draft')
            require(sample.get('draft') in ('empty', 'first', 'other', 'fresh', 'unmatched'))
            if op in CREATE_CHAT and 'empty' in boxes:
                roles.add('empty')
                require(boxes['empty'][3] <= boxes['editor'][1])
                if op in BACKS:
                    require(boxes['touch'] == boxes['back'])
            elif op in D_EDITOR:
                roles.add('empty')
                require(boxes['empty'][3] <= boxes['editor'][1])
                if op not in ('D-first-draft-reopened', 'back-unsent'):
                    require(sample['draft'] == 'first' and sample['ime'] == (op in ('D-unsent-first-letter', 'dismiss-first')))
                if op in ('back-first', 'back-unsent'):
                    require(boxes['touch'] == boxes['back'])
            elif op in ('H-both-confirmations-withheld', 'leave-held', 'I-request-withheld-before-leave', 'leave-interrupted'):
                roles |= {'sending', 'empty'}
                require(sample['draft'] == 'first' and boxes['empty'][3] <= boxes['editor'][1]
                        and boxes['editor'][3] <= boxes['sending'][1])
                if op in ('leave-held', 'leave-interrupted'):
                    require(boxes['touch'] == boxes['back'])
            elif op in ('send', 'S-before-send', 'H-before-send', 'I-before-send'):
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
                    require(sample['stop'])
                    roles.add('running')
                if op in BACKS or op == 'leave':
                    require(boxes['touch'] == boxes['back'])
                if op in ('dismiss', 'dismiss-fresh', 'keyboard-dismissed', 'fresh-keyboard-dismissed'):
                    require(sample['ime'] == op.startswith('dismiss'))
    require(set(boxes) == roles and set(sample) == keys)
    if 'row' in boxes:
        require(inside(boxes['row'], boxes['list']))
    if 'thread' in boxes:
        require(boxes['thread'][3] <= boxes['editor'][1])
        for key in ('user', 'reply', 'copy'):
            if key in boxes:
                require(inside(boxes[key], boxes['thread']))


def inside(box, parent):
    return parent[0] <= box[0] and parent[1] <= box[1] and box[2] <= parent[2] and box[3] <= parent[3]


def unique_pairs(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


class Channel:
    def __init__(self, stream, attempt, kind):
        self.steps = STEPS[kind]
        self.stream, self.attempt = stream, attempt
        self.pid = None
        self.time = self.seq = self.step = 0
        self.packets = []

    def call(self, op, **fields):
        base = self.steps[self.step]
        require(op == base)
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
            self.steps = route(self.steps, op, sample)
        self.packets.append(packet)
        self.seq += 1
        self.step += 1
        return sample


class Controls:
    """Use only the instrumentation channel. No legacy device fallbacks."""

    def __init__(self, relay, channel, seed):
        self.relay, self.trace, self.channel, self.seed = relay, relay.trace, channel, seed
        self.back_count = 0
        self.opens = 0

    def call(self, op, **payload):
        require(not self.trace.find('probe-unresolved') and not self.trace.find('unauthorized'))
        observe = observation(op)
        if observe and op not in RETURNS:
            self.trace('capture-start', name=op)
        if op in ('connect', 'sign-in'):
            self.trace('startup-action', name=op)
        self.trace('control-begin', name=op, index=self.channel.seq)
        sample = self.channel.call(op, **payload)
        with self.trace.lock:
            require(not self.trace.find('probe-unresolved') and not self.trace.find('unauthorized'))
            self.trace('control-end', name=op, index=self.channel.seq - 1, uptime=self.channel.time)
            if sample is not None:
                if observe:
                    self.trace('frame', name=op, pid=str(self.channel.pid), **foreground(sample),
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
        leave = {'H': 'leave-held', 'I': 'leave-interrupted'}.get(self.relay.kind, 'leave')
        self.call({('New chat', '新对话'): 'new', ('Back', '返回'): leave}[label, fallback])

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
        require(name in ('S-in-place-reply', 'S-normal-reply', *RETURNS) and self.snap(name)['reply'])

    def late_create_page(self, sid, xid, seed_id, seed_title, target_title):
        from first_wire import late_samples
        require(seed_title == self.seed['title'] and target_title == 'Untitled' and sid != seed_id)
        for name, boundary in late_samples(self.trace, sid, xid, target_title):
            sample = self.snap(name)
            event = single(self.trace.events, 'frame', name=name)
            created = 'empty' in sample['boxes']
            self.trace('late-create-page', name=name, sid=sid, xid=xid, seed=seed_id, boundarySeq=boundary.get('seq'),
                       frameSeq=event['seq'], page='created' if created else 'seed', displayedSid=sid if created else seed_id)
        return sample, event

    def reopen_after_create(self, frame, event, seed_title, lang):
        self.trace('late-create-back')
        self.call('late-back')
        if 'list' not in self.snap('C-first-back')['boxes']:
            self.call('back')
        self.snap('C-returned-to-list')
        self.open_seed(seed_title)
        self.snap('C-seed-draft-restored')

    def observe_system_back(self, name):
        before = self.call('system-back')
        after = self.snap(name)
        self.trace('system-back', phase='create-pending', result='left-app' if after.get('stopped') else 'sessions',
                   **foreground(after), keyboardBefore=before['ime'], keyboardAfter=after['ime'])

    def resume_after_back(self):
        if single(self.trace.events, 'system-back', phase='create-pending')['result'] == 'left-app':
            self.trace('launcher-start')
            result = adb('shell', 'am', 'start', '-W', '-a', 'android.intent.action.MAIN', '-c',
                         'android.intent.category.LAUNCHER', '-f', '0x10200000', '-n', MAIN)
            require('Status: ok' in result.splitlines() and adb('shell', 'pidof', APP) == str(self.channel.pid))
            self.trace('launcher-result', pid=str(self.channel.pid))
        if 'list' not in self.snap('C-foreground')['boxes']:
            self.call('cb-back')
        self.snap('C-returned-to-list')

    def draft_list(self, sid):
        require(sid == self.relay.target)
        ready = self.snap('D-list-ready')
        self.trace('returned-to-list', target=sid)
        listing = self.snap('D-list-after-return')
        require(ready == listing and listing['row'] == self.seed['sid'] and listing['draftRow'] in ('absent', sid))
        return listing['draftRow'] == sid

    def reopen_unsent(self, sid):
        self.trace('reopen-touch', name='D-first-draft-reopened', sid=sid)
        require(self.call('reopen-draft')['draftRow'] == sid)
        self.snap('D-first-draft-reopened')
        self.call('back-unsent')

    def open_seed(self, title):
        require(title == self.seed['title'])
        first = 'open-after-absent' if self.channel.steps == D_ABSENT else 'open-seed'
        if self.relay.kind == 'C':
            first = 'open-pending'
        self.call((first, 'restore-seed')[self.opens])
        self.opens += 1

    def keyboard_back(self, text):
        suffix = {FIRST: '-first', OTHER: '', FRESH: '-fresh'}[text]
        self.call('dismiss' + suffix)
        self.snap({FIRST: 'D-first-keyboard-dismissed', OTHER: 'keyboard-dismissed', FRESH: 'fresh-keyboard-dismissed'}[text])
        self.trace('system-back', phase='ime-dismissal', result='keyboard-dismissed', foreground='app',
                   keyboardAfter=False, draft=digest(text), page='chat')

    def back_icon(self):
        self.call(BACKS[self.back_count])
        self.back_count += 1

    def replace_first_draft(self):
        self.trace('replace-touch', draft=digest(FRESH))
        self.call('replace')

    def reopen_reply(self, title, name):
        require(title == FIRST and name in ('S-normal-reply', *RETURNS))
        self.snap(name + '-list')
        self.trace('reopen-touch', name=name, titleHash=digest(FIRST))
        if name in RETURNS:
            self.trace('capture-start', name=name)
        self.call(RETURNS.get(name, 'reopen'))
        self.observe_reply(name)


@contextmanager
def session(relay, seed, proof):
    require(relay.kind in STEPS and preflight() == proof['serial'] and proof['runner'] == COMPONENT)
    installed(APP, proof['apkSha256'])
    installed(APP + '.test', proof['controlsSha256'])
    trace = relay.trace
    require(adb('shell', 'pm', 'clear', APP + '.test') == 'Success')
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
            endpoints = {endpoint, 'tcp:' + str(relay.server_port)}
            mappings = [r.split()[-2:] for r in adb('reverse', '--list').splitlines()]
            require(len(mappings) == 2 and all([p, p] in mappings for p in endpoints))
            trace('controls-connected', port=port, serial=proof['serial'], runner=COMPONENT, batch=proof['batch'],
                  controlsSha256=proof['controlsSha256'], apkSha256=proof['apkSha256'], attempt=attempt)
            trace('startup-command', name='clear')
            require(adb('shell', 'pm', 'clear', APP) == 'Success')
            trace('startup-result', name='clear', result='ok')
            trace('startup-command', name='start')
            cmd = ['adb', 'shell', 'am', 'instrument', '-w', '-e', 'port', str(port), '-e', 'attempt', attempt,
                   '-e', 'kind', relay.kind, COMPONENT]
            process = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                with listener.accept()[0] as connection:
                    connection.settimeout(30)
                    with connection.makefile('rwb') as stream:
                        channel = Channel(stream, attempt, relay.kind)
                        trace.channel = channel
                        channel.call('start')
                        require(adb('shell', 'pidof', APP) == str(channel.pid) and process.poll() is None)
                        trace('startup-result', name='start', result='ok', pid=str(channel.pid))
                        device = Controls(relay, channel, seed)
                        yield device
                        require(adb('shell', 'pidof', APP) == str(channel.pid) and process.poll() is None)
                        device.call('finish')
                        require(channel.step == len(channel.steps) and not stream.read(1))
                require(process.wait(timeout=15) == 0)
                trace('controls-finished', pid=str(channel.pid), attempt=attempt, count=channel.seq)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait(timeout=5)
        finally:
            adb('reverse', '--remove', endpoint)
            require(all(endpoint not in r.split()[-2:] for r in adb('reverse', '--list').splitlines()))
            trace('controls-removed', port=port)


@dataclass(frozen=True)
class HostRun:
    """Live references owned by the install/relay process; never reconstructed from an export."""
    checkout: Path
    out: Path
    source: dict
    installation: dict
    login: tuple
    events: list
    channel: Channel

    def verify(self, out, name, qa):
        require(out == self.out and name in CASES and qa == self.source['qa'])
        kind = name.split('-')[1]
        steps = STEPS[kind]
        for packet in self.channel.packets:
            steps = route(steps, packet['op'], packet.get('sample'))
        require(self.channel.steps == steps)
        require(self.source == build_proof(self.checkout, out.parent / 'first-controls', out, qa))
        proof = self.installation
        require(proof == json.loads((out / 'installed.json').read_bytes(), object_pairs_hook=unique_pairs))
        require(proof['batch'] == self.source['batch'] and proof['controlsSha256'] == proof['deviceControlsSha256'] == self.source['controls-apk-sha256']
                and proof['controlsTree'] == self.source['controls-tree'] and proof['runner'] == COMPONENT
                and proof['certificateSha256'] == self.source['debug-certificate-sha256']
                and proof['apkSha256'] == proof['deviceSha256'] == self.source['debug-apk-sha256'])
        expected, observed = self.login
        directory = out / name
        events = self.events
        require((directory / 'timeline.jsonl').read_bytes() == b''.join((json.dumps(e) + '\n').encode() for e in events))
        require((directory / 'owner-issuance.json').read_bytes() == (json.dumps(observed['account'], indent=2) + '\n').encode())
        require(startup_proven(name, events, self.login, expected['origin']))
        attempt, pid = expected['attempt'], str(self.channel.pid)
        link = single(events, 'controls-connected', serial=proof['serial'], runner=COMPONENT, batch=proof['batch'],
                      controlsSha256=proof['controlsSha256'], apkSha256=proof['apkSha256'], attempt=attempt)
        start = single(events, 'startup-result', name='start', pid=pid)
        close = single(events, 'controls-finished', attempt=attempt, pid=pid, count=len(self.channel.packets))
        require(ordered(single(events, 'case-begin', name=name, batch=proof['batch']), link, start,
                        single(events, 'case-finished', name=name), close,
                        single(events, 'controls-removed', port=link['port']), single(events, 'force-stop', result='ok'),
                        single(events, 'reverse-removed', mappings=[], errors=[]),
                        single(events, 'device-idle', serial=proof['serial'])))
        require(not any(matches(events, k) for k in ('unauthorized', 'probe-unresolved', 'probe-failed', 'relay-error'))
                and all(e.get('source') == 'android' for e in matches(events, 'request')))
        require(all(single(events, 'process-stopped', service=service) for service in ('model', 'agent', 'server')))
        for listener in matches(events, 'listener-started'):
            require(ordered(listener, single(events, 'listener-stopped', port=listener['port'])))
        seed, created = expected['seed']['sid'], single(events, 'created')['sid']
        require(created != seed and self.channel.step == len(steps) and self.channel.attempt == attempt)
        require([p['op'] for p in self.channel.packets] == list(steps))
        previous = start
        for i, packet in enumerate(self.channel.packets):
            require(packet['seq'] == i and packet['attempt'] == attempt and str(packet['pid']) == pid)
            if not i:
                continue
            op = packet['op']
            begin = single(events, 'control-begin', name=op, index=i)
            end = single(events, 'control-end', name=op, index=i, uptime=packet['time'])
            require(ordered(previous, begin, end))
            previous = end
            if op in ('connect', 'sign-in', 'finish'):
                continue
            sample = packet['sample']
            validate(op, sample)
            if 'row' in sample:
                target = op in TARGET_LISTS or op == 'reopen' or op in RETURNS.values()
                require(sample['row'] == (created if target else seed))
                require(op == 'settings' or sample['language'] == name[:2])
                if op in D_LIST:
                    require(sample['draftRow'] == ('absent' if steps == D_ABSENT else created))
            if observation(op):
                view = single(events, 'frame', name=op, controlSeq=i, pid=pid, **foreground(sample),
                              keyboard=sample['ime'], controls=sample)
                require(ordered(single(events, 'capture-start', name=op), begin, end, view))
            else:
                view = single(events, 'control-action', name=op, controlSeq=i, controls=sample)
                require(ordered(end, view))
            previous = view
        frames = sum(map(observation, steps))
        require(ordered(previous, close) and len(matches(events, 'control-begin')) == len(matches(events, 'control-end')) == len(steps)-1
                and len(matches(events, 'frame')) == len(matches(events, 'capture-start')) == frames
                and len(matches(events, 'control-action')) == len(steps)-frames-4)
        require(ordered(single(events, 'control-begin', name='new'), single(events, 'create')))
        if kind in ('H', 'I', 'S'):
            require(ordered(single(events, 'control-begin', name='send'), single(events, 'prompt')))
        if kind in ('C', 'CB'):
            for op in ('C-returned-to-list', *STACK, *LATE_FRAMES[1:], 'C-system-back-pending'):
                if op in steps:
                    i = steps.index(op)
                    duration = self.channel.packets[i]['time'] - self.channel.packets[i-1]['time']
                    require(duration >= (500 if op == 'C-system-back-pending' else 250))
            for action, prior in (('late-back', LATE_FRAMES[-1]), ('cb-back', 'C-foreground')):
                if action in steps:
                    sample = self.channel.packets[steps.index(action)]['sample']
                    frame = self.channel.packets[steps.index(prior)]['sample']
                    require(sample == {**frame, 'boxes': {**frame['boxes'], 'touch': frame['boxes']['back']}})
        if kind == 'D':
            first, second = (self.channel.packets[steps.index(op)] for op in ('D-list-ready', 'D-list-after-return'))
            require(first['sample'] == second['sample'] and second['time'] - first['time'] >= 250)
            if steps != D_ABSENT:
                require(self.channel.packets[steps.index('D-first-draft-reopened')]['sample']['draft']
                        == self.channel.packets[steps.index('back-unsent')]['sample']['draft'])
        open_seed = 'open-after-absent' if steps == D_ABSENT else 'open-seed'
        if kind == 'C':
            open_seed = 'open-pending'
        restored = {'D': 'D-existing-draft-after-reopen', 'I': 'I-seed-new-draft-restored', 'C': 'C-seed-draft-restored',
                    'CB': 'C-seed-draft-restored'}.get(kind, kind + '-other-chat-draft-restored')
        require(ordered(single(events, 'control-begin', name=open_seed), single(events, 'control-end', name='enter-other'),
                        single(events, 'control-begin', name='dismiss'), single(events, 'frame', name='keyboard-dismissed'),
                        single(events, 'control-begin', name='restore-seed'), single(events, 'frame', name=restored)))
        for op in ('dismiss', 'keyboard-dismissed'):
            require(self.channel.packets[steps.index(op)]['sample']['draft'] == 'other')
        if kind == 'H':
            for op in ('dismiss-fresh', 'fresh-keyboard-dismissed'):
                require(self.channel.packets[steps.index(op)]['sample']['draft'] == 'fresh')
            for channel in ('http', 'sse'):
                require(ordered(single(events, 'leave-touch-start'), single(events, 'control-begin', name='leave-held'),
                                single(events, 'closed', channel=channel), single(events, 'model-release')))
            for label, action in RETURNS.items():
                begin, end = (single(events, event, name=action) for event in ('control-begin', 'control-end'))
                requests = [r for r in matches(events, 'request', method='GET', path='/api/sessions/' + created)
                            if ordered(begin, r, end)]
                require(len(requests) == 1)
                require(ordered(single(events, 'reopen-touch', name=label), single(events, 'capture-start', name=label),
                                begin, requests[0], single(events, 'wire', channel='snapshot', xid=requests[0]['xid']),
                                end, single(events, 'frame', name=label)))
            require(ordered(single(events, 'replace-touch'), single(events, 'control-begin', name='replace'),
                            single(events, 'draft', sid=created, draft=digest(FRESH))))
