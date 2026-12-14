#!/usr/bin/env python3
"""Validate API 35 first-chat runs using retained UI, state and transport observations."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import traceback
from xml.etree import ElementTree as ET

from first_diagnostics import connect_controls, connect_page, locale_matches, valid_connect_png, visibility

BASE = 'adf100f1bb225a178506d8900f3ae1a7922f3bb6'
TREE = '3695169010d3928f6efa536a7364287c9b8d17cd'
OLD_BASE = 'cc32558eecafdd491cf5e3954798395535896af4'
QA_TREES = (
    'e899dc8cc10efd82f1305fd94727ad41fe5f7374',
    '4d4bf52f2f1ebabb6b78cc87f94e9de5974788d0',
    '6656ed1f20802cd92fb6fcf105867e90c6e6ffa9',
    '081bac9377bbe76265eef86e4c2a3a5c7fa1ad3f',
    '66796d06a68939d9d87fe7a7ac2ba63c8577dd59',
)
JOIN_TREE = '96c9cfe7e002c7b4dfc21380adf7f782dc384e70'
PHASE1_TREE = '4684e3dda7fe999d0404f98a0a357563c6891275'
PHASE2_TREE = '4a2a227d2b6cafc7826df50451c6fa2a2b297614'
PHASE3_TREE = 'a95fa182ef283b8354282375268e429cee534280'
PHASE4_TREE = 'cbddca2ed6c22b4f670d66f2b2076c097c7145f5'
PINS = {'candidate': BASE, 'candidate-tree': TREE, 'prior-qa-tree': QA_TREES[-1], 'join-tree': JOIN_TREE,
        'phase1-tree': PHASE1_TREE, 'phase2-tree': PHASE2_TREE, 'phase3-tree': PHASE3_TREE, 'phase4-tree': PHASE4_TREE}
QA_PATHS = {'apps/android/scripts/' + name for name in (
    'first-native.sh', 'first_check.py', 'first_diagnostics.py', 'first_host_test.py', 'first_wire.py',
)} | {'docs/qa/qa.md', 'docs/qa/evidence-index.md'}
KINDS = ('S', 'C', 'CB', 'D', 'I', 'H')
FIRST, OTHER, FRESH = 'FirstLetter23', 'NextDraft23', 'ReturnDraft23'
FINAL = {'C': 'C-created-no-prompt', 'CB': 'C-created-no-prompt', 'D': 'D-unsent-and-findable-reference',
         'I': 'I-client-request-not-forwarded', 'H': 'H-service-accepted-and-once', 'S': 'S-one-normal-run'}
MAIN = 'dev.bangent.app/dev.bangent.app.MainActivity'
APP = 'dev.bangent.app'
COMPOSER = ('Message Bangent…', '给 Bangent 发消息…')

LATE_FRAMES = ('C-after-late-create', 'C-consumption-sample-1', 'C-consumption-sample-2')
FRAMES = {
    'C': ('C-competing-chat-before-create-return', 'C-competing-chat-ime-hidden', *LATE_FRAMES,
          'C-first-back', 'C-returned-to-list', 'C-seed-draft-restored'),
    'CB': ('C-system-back-pending', 'C-after-reopen-seed-draft', 'C-seed-draft-restored'),
    'D': ('D-unsent-first-letter', 'D-list-after-return', 'D-existing-draft-after-reopen'),
    'I': ('I-before-send', 'I-request-withheld-before-leave', 'I-next-chat-draft', 'I-seed-new-draft-restored'),
    'H': ('H-before-send', 'H-both-confirmations-withheld', 'H-other-chat-new-draft', 'H-other-chat-draft-restored',
          'H-return-to-submitted-chat', 'H-second-return', 'H-new-draft-after-return', 'H-new-draft-after-reopen'),
    'S': ('S-before-send', 'S-running', 'S-in-place-reply', 'S-other-chat-new-draft', 'S-other-chat-draft-restored', 'S-normal-reply'),
}


def source_manifest(qa_sha):
    def git(*args):
        return subprocess.check_output(['git', '--no-replace-objects', *args], text=True).rstrip('\n')

    def commit(ref):
        return git('show', '-s', '--format=%T %P', ref).split()

    def changed(base):
        paths = git('diff', '--name-only', '--no-renames', '-z', base, 'HEAD')
        return set(paths.rstrip('\0').split('\0')) if paths else set()

    if qa_sha != git('rev-parse', 'HEAD') or len(commit('HEAD')) != 2:
        raise ValueError('Expected the exact dispatched SHA with five single-parent QA deltas above the join')
    qa_tree, phase4 = commit('HEAD')
    fourth = commit(phase4)
    if len(fourth) != 2 or fourth[0] != PHASE4_TREE:
        raise ValueError('Expected the reviewed window and locale QA delta as the single parent')
    phase3 = fourth[1]
    third = commit(phase3)
    if len(third) != 2 or third[0] != PHASE3_TREE:
        raise ValueError('Expected the reviewed startup QA delta as the single parent')
    phase2 = third[1]
    second = commit(phase2)
    if len(second) != 2 or second[0] != PHASE2_TREE:
        raise ValueError('Expected the reviewed second QA delta as the single parent')
    phase1 = second[1]
    first = commit(phase1)
    if len(first) != 2 or first[0] != PHASE1_TREE:
        raise ValueError('Expected the reviewed first QA delta as the single parent')
    join = first[1]
    joined = commit(join)
    if len(joined) != 3 or joined[0] != JOIN_TREE or joined[2] != BASE or commit(BASE)[0] != TREE:
        raise ValueError('Expected reviewed join tree with the exact pristine product as second parent')
    prior = current = joined[1]
    for expected in reversed(QA_TREES):
        row = commit(current)
        if len(row) != 2 or row[0] != expected:
            raise ValueError('Expected five reviewed single-parent QA trees in order')
        current = row[1]
    if current != OLD_BASE or git('rev-parse', OLD_BASE + '^{tree}') != '3f0c62dd3dfbdd391847115e1345c7b8f5814c59':
        raise ValueError('Wrong original QA base')
    delta = changed(phase4)
    if (delta != QA_PATHS - {'apps/android/scripts/first-native.sh', 'apps/android/scripts/first_diagnostics.py'}
            or not changed(phase3) <= QA_PATHS or not changed(phase2) <= QA_PATHS
            or not changed(phase1) <= QA_PATHS or not changed(join) <= QA_PATHS
            or not changed(BASE) <= QA_PATHS | {'.github/workflows/android-emulator-qa.yml'}):
        raise ValueError('Unexpected path outside the reviewed QA overlay or incomplete delta')
    return {'qa': qa_sha, 'qa-tree': qa_tree, 'phase4': phase4, 'phase3': phase3, 'phase2': phase2, 'phase1': phase1,
            'join': join, 'prior-qa': prior, **PINS}


def read_source(path):
    rows = [line.split('\t', 1) for line in path.read_text().splitlines()]
    if any(len(row) != 2 for row in rows) or len(dict(rows)) != len(rows):
        return {}
    return dict(rows)


def digest(value):
    return sha256(value.encode()).hexdigest()


def selected_cases(selection):
    if re.fullmatch(r'(en|zh)-(C|CB|D|I|H|S)', selection):
        return [selection]
    if selection not in ('all', 'en', 'zh'):
        raise ValueError('invalid selection')
    languages = ('en', 'zh') if selection == 'all' else (selection,)
    return [f'{language}-{kind}' for language in languages for kind in KINDS]


def matches(events, event_name, **fields):
    return [event for event in events if event.get('event') == event_name
            and all(event.get(key) == value for key, value in fields.items())]


def observed_file(directory, item, filename_key='filename', hash_key='sha256'):
    name = item.get(filename_key)
    if directory is None or not isinstance(name, str) or Path(name).name != name:
        return None
    try:
        raw = (Path(directory) / name).read_bytes()
        return raw if sha256(raw).hexdigest() == item.get(hash_key) else None
    except OSError:
        return None


def is_digest(value):
    return isinstance(value, str) and re.fullmatch(r'[0-9a-f]{64}', value) is not None


def valid_listing(rows):
    return (isinstance(rows, list) and all(isinstance(row, dict) and isinstance(row.get('id'), str)
            and row['id'] and isinstance(row.get('title'), str) and row['title'] for row in rows)
            and len({row['id'] for row in rows}) == len(rows))


def node_labels(root):
    return {node.get(key) for node in root.iter('node') if node.get('package') == APP
            for key in ('text', 'content-desc') if node.get(key)} if root is not None else set()


def list_page(root, lang):
    labels = node_labels(root)
    return ('New chat' if lang == 'en' else '新对话') in labels and not labels.intersection(COMPOSER)


def chat_rows(root, title):
    if root is None or not title:
        return []
    parents = {child: parent for parent in root.iter() for child in parent}
    rows = set()
    for node in root.iter('node'):
        if node.get('package') != APP:
            continue
        labels = (node.get('text', ''), node.get('content-desc', ''))
        if not any(value == title or value.startswith((title + ',', title + '\n')) for value in labels):
            continue
        while node.get('package') == APP:
            if node.get('clickable') == 'true' and node.get('enabled') == 'true':
                rows.add(node)
                break
            node = parents.get(node)
            if node is None:
                break
    return list(rows)


def page_identity(root, activity, seed_title, target_title):
    if root is None or not activity or not list(root.iter('node')):
        return 'unknown'
    if activity != MAIN:
        return ('other-activity' if any(node.get('package') == activity.split('/')[0] for node in root.iter('node'))
                else 'unknown')
    labels = node_labels(root)
    if labels.intersection(COMPOSER):
        if seed_title in labels and target_title not in labels:
            return 'seed'
        if target_title in labels and seed_title not in labels:
            return 'created'
        return 'unknown-chat'
    if any(list_page(root, lang) for lang in ('en', 'zh')):
        return 'sessions'
    return 'other-app-page' if labels else 'unknown'


def create_return(events, sid, xid):
    for event in events:
        if event.get('channel') == 'create' and event.get('sid') == sid and event.get('xid') == xid and (
                event.get('event') == 'wire' or event.get('event') == 'closed'
                and event.get('reason') in ('client-eof', 'socket-error')):
            return event
    return None


def single(events, event, **fields):
    rows = matches(events, event, **fields)
    return rows[0] if len(rows) == 1 else {}


def ordered(*rows):
    return all(a and b and a['seq'] < b['seq'] for a, b in zip(rows, rows[1:]))


def android_request(events, xid, path, method='GET'):
    row = single(events, 'request', xid=xid) if xid else {}
    return row if (row.get('source') == 'android' and row.get('method') == method and row.get('path') == path) else {}


def c_snapshot(events, sid, title, start, draft, receipts):
    path = f'/api/sessions/{sid}'
    for req in matches(events, 'request', path=path, method='GET', source='android'):
        xid = req.get('xid')
        if req != android_request(events, xid, path):
            continue
        forwarded = single(events, 'forward', xid=xid, sid=sid)
        snapshot = single(events, 'snapshot', xid=xid)
        wire = single(events, 'wire', channel='snapshot', xid=xid)
        if not ordered(start, req, forwarded, snapshot, wire):
            continue
        cursor = snapshot.get('cursorHash')
        fields = dict(sid=sid, responseSid=sid, titleHash=digest(title), draft=digest(draft),
                      receipts=receipts, cursorHash=cursor)
        if (snapshot.get('status') == 200 and is_digest(cursor) and cursor != digest('')
                and fields.items() <= snapshot.items() and fields.items() <= wire.items()):
            return wire
    return {}


def create_consumption(events, boundary, sid, target_title):
    # ChatViewModel can start this subscription only after installing the snapshot.
    if not boundary or boundary.get('event') != 'wire' or not sid or not target_title:
        return {}
    if len(matches(events, 'request', source='android', method='GET', path=f'/api/sessions/{sid}')) != 1:
        return {}
    snapshot = c_snapshot(events, sid, target_title, boundary, '', [])
    if not snapshot:
        return {}
    path = f'/api/sessions/{sid}/events'
    for req in matches(events, 'request', path=path, lastEventIdHash=snapshot['cursorHash']):
        xid = req.get('xid')
        forward = single(events, 'forward', xid=xid, sid=sid)
        if (req == android_request(events, xid, path) and xid not in (boundary['xid'], snapshot['xid'])
                and ordered(snapshot, req, forward)):
            return forward
    return {}


def session_file_valid(result):
    file = result.get('sessionFile')
    if not isinstance(file, dict):
        return False
    status, relative = file.get('status'), file.get('path')
    if status != 'unallocated':
        if not isinstance(relative, str):
            return False
        path = Path(relative)
        if (path.is_absolute() or path.as_posix() != relative or len(path.parts) < 3
                or path.parts[0] != 'sessions' or '..' in path.parts or path.suffix != '.jsonl'):
            return False
    if status == 'written':
        entries = result['sessionEntries']
        return (is_digest(result.get('fileSha256')) and bool(entries) and entries[0].get('type') == 'session'
                and isinstance(entries[0].get('id'), str) and bool(entries[0]['id']))
    return ((status == 'unallocated' and 'path' not in file or status == 'allocated-not-written')
            and 'fileSha256' not in result and not result['sessionEntries'] and result['db']['prompted'] == 0
            and result['api']['running'] is False and result['api']['receipts'] == [] and result['api']['messages'] == [])


def valid_calls(calls):
    return (isinstance(calls, list) and all(isinstance(call, list) and len(call) == 4
            and type(call[0]) is int and call[0] > 0 and isinstance(call[1], str)
            and isinstance(call[2], str) and is_digest(call[3]) for call in calls))


def valid_turn(row):
    return (isinstance(row, list) and len(row) == 5 and isinstance(row[0], str) and is_digest(row[1])
            and all(value is None or isinstance(value, str) for value in row[2:]))


def valid_entry(entry):
    if not isinstance(entry, dict) or not isinstance(entry.get('type'), str):
        return False
    if entry.get('type') == 'message':
        return valid_turn(entry.get('message'))
    if entry.get('customType') == 'bangent_prompt':
        data = entry.get('data')
        return isinstance(data, dict) and all(isinstance(data.get(k), str) and data[k] for k in ('requestId', 'disposition'))
    return True


def verified_context(sample, pid, language, locales, controls):
    try:
        before, after = sample['before'], sample['after']
        proof = visibility(before['scene'], controls, pid, before['keyboard'])
        return (set(sample) == set('seq ms event phase before after dump pixels page controls reason systemLanguage appLocaleOverride'.split())
                and set(before) == set('activity pid scene locales keyboard errors proof window'.split())
                and before == after and before['errors'] == [] and before['activity'] == MAIN and before['pid'] == pid
                and type(before['keyboard']) is bool and before['window'] == 'target' and before['proof'] == proof
                and proof['status'] == 'clear' and sample['controls'] == controls and sample['dump'] == 'ok'
                and sample['page']['language'] == language and before['locales'] == locales and locale_matches(locales, language)
                and sample['systemLanguage'] == locales['systemLanguage'] and sample['appLocaleOverride'] == locales['appLocaleOverride'])
    except (KeyError, TypeError, ValueError, AttributeError, IndexError):
        return False


def login_observations(directory):
    # No trusted device source exists. Neither files nor timeline claims can supply it.
    return None


def login_matches(observed, events, origin, pid, contexts, address, connect, signed):
    def tap(role, sample, index):
        left, top, right, bottom = sample['controls'][role]
        operation = dict(kind='tap', role=role, at=index, bounds=[left, top, right, bottom],
                         x=(left + right) // 2, y=(top + bottom) // 2, pid=pid)
        if role in ('address', 'login', 'password'):
            operation.update(before=False, after=True)
        return operation

    def entry(role, index):
        return dict(kind='input', role=role, at=index, pid=pid)

    expected = [tap('address', address, single(events, 'startup-action', name='address-focus')['seq']),
                entry('address', single(events, 'startup-sample', phase='focused', reason='ready')['seq'] + 1),
                tap('connect', connect, single(events, 'startup-action', name='connect-touch')['seq'] + 1)]
    for role in ('login', 'password'):
        expected.extend((tap(role, contexts[role], single(events, 'startup-action', name=role + '-focus')['seq']),
                         entry(role, single(events, 'startup-action', name=role + '-input')['seq'] + 1)))
    expected.append(tap('sign-in', contexts['sign-in'], single(events, 'startup-action', name='login-touch')['seq'] + 1))
    login = single(events, 'request', path='/api/auth/login')
    if not login or not login.get('xid') or single(events, 'request', xid=login['xid']) != login:
        return False
    if (login['seq'] != expected[-1]['at'] or login.get('source') != 'android' or login.get('method') != 'POST'
            or login.get('origin') != origin or login.get('host') != origin.removeprefix('http://')
            or login.get('localPort') != int(origin.rsplit(':', 1)[1]) or login.get('peerHost') != '127.0.0.1'):
        return False
    result = dict(origin=origin, xid=login['xid'], account='fixture-owner', outcome='authenticated',
                  at=login['seq'] + 1)
    target = dict(role='sessions', bounds=contexts['sessions']['controls']['sessions'], pid=pid,
                  at=contexts['sessions']['seq'])
    if not isinstance(observed, dict) or observed != dict(operations=expected, service=result, target=target):
        return False
    for operation in observed['operations']:
        if 'before' in operation and (operation['before'] is not False or operation['after'] is not True):
            return False
    return result['at'] <= target['at'] < signed['seq']


def startup_proven(events, directory, origin, roots):
    observed = login_observations(directory)
    if not observed or any(matches(events, event) for event in (
            'startup-failed', 'startup-diagnostic-error', 'probe-unresolved', 'login-result')):
        return False
    actions = [row.get('name') for row in matches(events, 'startup-action')]
    required = ['address-focus', 'connect-touch', 'login-focus', 'login-input', 'password-focus', 'password-input']
    if actions not in (required + ['login-touch'], required + ['login-ime-back', 'login-touch']):
        return False
    commands = [e for e in events if e['event'] in ('startup-command', 'startup-result')]
    if [(e['event'], e.get('name'), e.get('result')) for e in commands] != [
            ('startup-command', 'clear', None), ('startup-result', 'clear', 'ok'),
            ('startup-command', 'start', None), ('startup-result', 'start', 'ok')]:
        return False
    order = [single(events, 'reverse'), *commands]
    pid, language, locales = None, None, None
    for phase, name in (('empty', 'connect-empty'), ('entered', 'connect-address-entered'), ('submit', 'connect-submit')):
        sample = single(events, 'startup-sample', phase=phase, reason='ready')
        item = single(events, 'frame', name=name)
        stem = ('frame-00-' if phase == 'entered' else 'startup-') + name
        if (name not in roots or not sample or not item or item.get('xml') != stem + '.xml'
                or item.get('filename') != stem + '.png' or item.get('captureErrors') != []
                or item.get('observation') != sample['seq'] or item.get('foreground') != 'app'
                or item.get('activity') != MAIN or type(item.get('keyboard')) is not bool
                or phase == 'submit' and item['keyboard']):
            return False
        page, safe, field, button = connect_page(roots[name], origin, phase != 'empty')
        if (page['reason'] != 'ready' or page != sample.get('page') or not safe
                or safe != observed_file(directory, item, 'xml', 'xmlSha256')
                or not valid_connect_png(observed_file(directory, item), button)):
            return False
        if not pid:
            pid, language, locales = item.get('pid'), page['language'], sample.get('before', {}).get('locales')
        controls = connect_controls(field, button)
        if (not isinstance(pid, str) or not re.fullmatch('[1-9][0-9]{0,7}', pid) or item.get('pid') != pid
                or page['language'] != language or sample.get('pixels') != 'masked'
                or not verified_context(sample, pid, language, locales, controls) or sample['after']['keyboard'] != item['keyboard']):
            return False
        order.extend((sample, item))
        if phase == 'empty':
            address = sample
            focused = single(events, 'startup-sample', phase='focused', reason='ready')
            if (field.get('focused') != 'false' or not verified_context(focused, pid, language, locales, controls)
                    or focused['page'] != dict(page, focused=True)
                    or focused.get('pixels') != 'withheld'):
                return False
            order.extend((single(events, 'startup-action', name='address-focus'), focused))
        if phase == 'entered':
            order.append(single(events, 'connect-address-entered', frame=name))
        if phase == 'submit':
            connect = sample
    touch = single(events, 'startup-action', name='connect-touch')
    login = single(events, 'startup-action', name='login-touch')
    signed = single(events, 'signed-in')
    if not touch or not login or not signed or signed.get('pid') != pid:
        return False
    contexts = {}
    form_order = []
    if any(touch['seq'] < row['seq'] < signed['seq'] and row['event'] in ('frame', 'startup-diagnostic') for row in events):
        return False
    for sample in matches(events, 'startup-sample'):
        if sample['seq'] <= touch['seq']:
            continue
        if sample.get('pixels') != 'withheld' or sample['seq'] >= signed['seq']:
            return False
        if sample.get('reason') == 'context-observed':
            phase = sample.get('phase')
            controls = sample.get('controls', {})
            if (phase not in ('login', 'password', 'sign-in', 'sessions') or set(controls) != {phase}
                    or not verified_context(sample, pid, language, locales, controls)):
                return False
            page = dict(fields=0 if phase == 'sessions' else 2, language=language)
            if phase in ('login', 'password'):
                page['focused'] = sample['page'].get('focused')
                if type(page['focused']) is not bool:
                    return False
            if page != sample['page']:
                return False
            contexts[phase] = sample
    for phase in ('login', 'password'):
        focus = single(events, 'startup-action', name=phase + '-focus')
        entry = single(events, 'startup-action', name=phase + '-input')
        seen = matches(events, 'startup-sample', phase=phase, reason='context-observed')
        if (len(seen) != 2 or seen[0]['page']['focused'] or not seen[1]['page']['focused']
                or seen[0]['controls'] != seen[1]['controls'] or not ordered(seen[0], focus, seen[1], entry)):
            return False
        form_order.extend((seen[0], focus, seen[-1], entry))
    if (not contexts.get('sign-in') or contexts['sign-in']['after']['keyboard'] or not contexts.get('sessions')
            or contexts['sessions'].get('page', {}).get('language') != language
            or len(matches(events, 'force-stop')) != 1 or len(matches(events, 'signed-in')) != 1):
        return False
    requests = matches(events, 'request', source='android')
    if not requests or any(r['seq'] <= touch['seq'] for r in requests):
        return False
    order.extend((touch, single(requests, 'request', path='/api/health', method='GET'),
                  single(requests, 'request', path='/api/auth/state', method='GET'),
                  *form_order, contexts['sign-in'], login,
                  single(requests, 'request', path='/api/auth/login', method='POST'), contexts['sessions'], signed,
                  single(events, 'frame', name='language-and-seed'), single(events, 'case-finished'),
                  single(events, 'force-stop', result='ok'), single(events, 'reverse-removed')))
    return ordered(*order) and login_matches(observed, events, origin, pid, contexts, address, connect, signed)


def unresolved():
    return {'status': 'probe-failure', 'probeFailures': ['capture-source-unproven', 'startup-not-proven'], 'productRed': []}


def evaluate_case(name, events, directory=None):
    if not login_observations(directory):
        return unresolved()
    language, kind = name.split('-')
    probe, red = [], []

    def need(condition, label):
        if not condition:
            probe.append(label)
        return bool(condition)

    def product(condition, label):
        if not condition:
            red.append(label)

    def one(event, **fields):
        rows = matches(events, event, **fields)
        return rows[-1] if rows else {}

    def state(stage):
        rows = matches(events, 'inventory', stage=stage)
        raw = observed_file(directory, rows[0]) if len(rows) == 1 else None
        try:
            result = json.loads(raw) if raw else None
        except (ValueError, TypeError):
            result = None
        ok = (isinstance(result, dict) and isinstance(result.get('records'), dict)
              and valid_calls(result.get('calls')) and valid_listing(result.get('listed')))
        need(ok, 'inventory-unverifiable:' + stage)
        return result if ok else {}

    def record(proof, sid, label):
        result = proof.get('records', {}).get(sid, {})
        db, api = (result.get('db'), result.get('api')) if isinstance(result, dict) else (None, None)
        ok = (isinstance(db, dict) and isinstance(api, dict) and bool(sid)
              and db.get('sessionId') == api.get('sessionId') == sid
              and type(db.get('prompted')) is int and db['prompted'] in (0, 1)
              and 'deleted' in db and db['deleted'] is None and isinstance(api.get('running'), bool)
              and isinstance(api.get('title'), str) and bool(api['title'])
              and isinstance(api.get('receipts'), list) and all(isinstance(r, str) and r for r in api['receipts'])
              and isinstance(api.get('messages'), list) and all(valid_turn(row) for row in api['messages'])
              and isinstance(result.get('sessionEntries'), list) and all(valid_entry(e) for e in result['sessionEntries'])
              and is_digest(db.get('draftHash')) and is_digest(api.get('draftHash')))
        need(ok, label)
        if not ok:
            return {}
        host_ok = api.get('host') == 'running'
        file_ok = session_file_valid(result)
        need(host_ok, label + ':pi-host-unproven')
        need(file_ok, label + ':session-file-unproven')
        if host_ok and file_ok:
            product(db['draftHash'] == api['draftHash'], label + ':draft-api-db-mismatch')
            return result
        # Continue receipt and transcript checks when a sample contains them. New file/host observations
        # are still mandatory above; missing fields must not masquerade as missing original receipts.
        return result if kind in ('H', 'S') and 'sessionFile' not in result and is_digest(result.get('fileSha256')) else {}

    need(not matches(events, 'probe-failed') and not matches(events, 'relay-error'), 'case-execution-failed')
    need(matches(events, 'case-finished', name=name), 'case-not-finished')
    need(matches(events, 'backend', provider='pi', model='fake/fake-1'), 'local-pi-fake-not-proven')
    need(all(type(event.get('seq')) is int and event['seq'] == index for index, event in enumerate(events)),
         'timeline-sequence-invalid')
    need(all(type(event.get('ms')) is int and event['ms'] >= 0 and (index == 0 or
             type(events[index-1].get('ms')) is int and events[index-1]['ms'] <= event['ms'])
             for index, event in enumerate(events)), 'timeline-time-invalid')
    ui, roots, frame_events = {}, {}, {}
    for item in matches(events, 'frame'):
        label = item.get('name')
        frame_events[label] = item
        png = observed_file(directory, item)
        raw = observed_file(directory, item, 'xml', 'xmlSha256')
        png_ok = bool(png and png.startswith(b'\x89PNG\r\n\x1a\n'))
        need(png_ok, 'frame-unverifiable:' + str(label))
        try:
            root = ET.fromstring(raw) if raw else None
        except ET.ParseError:
            root = None
        xml_ok = root is not None and root.tag == 'hierarchy'
        need(xml_ok, 'ui-nodes-unverifiable:' + str(label))
        need(not item.get('captureErrors'), 'frame-capture-incomplete:' + str(label))
        if png_ok and xml_ok and not item.get('captureErrors'):
            roots[label] = root
            nodes = [node.attrib for node in root.iter('node') if node.get('package') == APP]
            if item.get('foreground') == 'app' and nodes:
                ui[label] = nodes
    for label in ('connect-address-entered', 'language-and-seed') + FRAMES[kind]:
        need(label in frame_events, 'missing-frame:' + label)
        if label in frame_events and label not in ('C-system-back-pending', *LATE_FRAMES):
            need(label in ui, 'app-not-foreground:' + label)

    def labeled(frame, text):
        return any(text in (node.get('text'), node.get('content-desc')) for node in ui.get(frame, []))

    def draft(frame, text):
        return any(node.get('class') == 'android.widget.EditText' and node.get('text') == text
                   for node in ui.get(frame, []))

    reverse = one('reverse')
    port = reverse.get('port')
    endpoint, origin = f'tcp:{port}', f'http://127.0.0.1:{port}'
    need(isinstance(port, int) and 0 < port < 65536, 'dynamic-relay-port-missing')
    need(any(row[-2:] == [endpoint, endpoint] for row in reverse.get('mappings', [])), 'reverse-endpoint-mismatch')
    need(draft('connect-address-entered', origin), 'ui-server-address-mismatch')
    need(startup_proven(events, directory, origin, roots), 'startup-not-proven')
    start, stop, finish = one('listener-started', port=port), one('listener-stopped', port=port), one('case-finished')
    need(bool(start and stop and finish) and start.get('seq', 0) < reverse.get('seq', 0)
         < finish.get('seq', 0) < stop.get('seq', 0), 'relay-lifecycle-incomplete')
    removed = one('reverse-removed', port=port)
    mappings = removed.get('mappings')
    need(bool(removed and stop) and reverse.get('seq', 0) < removed.get('seq', 0) < stop.get('seq', 0)
         and (not finish or finish.get('seq', 0) < removed.get('seq', 0)) and removed.get('errors') == []
         and isinstance(mappings, list) and all(isinstance(row, list) and len(row) == 3
             and all(isinstance(v, str) for v in row) and row[-2] != endpoint for row in mappings),
         'reverse-removal-not-proven')

    requests = matches(events, 'request', source='android')

    def android_snapshot(sid, start_seq, end_seq):
        for snap in matches(events, 'snapshot', sid=sid, status=200):
            xid = snap.get('xid')
            if any(req.get('xid') == xid and req.get('path') == f'/api/sessions/{sid}' and req.get('method') == 'GET'
                   and start_seq < req['seq'] < snap['seq'] < end_seq for req in requests):
                if any(snap['seq'] < wire['seq'] < end_seq for wire in matches(events, 'wire', channel='snapshot', sid=sid, xid=xid)):
                    return True
        return False

    need(bool(requests), 'app-requests-did-not-reach-relay')
    for req in requests:
        need(req.get('localPort') == port and req.get('host') == f'127.0.0.1:{port}'
             and req.get('origin') == origin and req.get('peerHost') == '127.0.0.1'
             and start.get('seq', 0) < req.get('seq', 0) < stop.get('seq', 0), 'app-request-endpoint-mismatch')
    need(any(req.get('path') == '/api/auth/login' and req.get('method') == 'POST' for req in requests),
         'app-login-request-not-observed')
    if 'startup-not-proven' in probe:
        return {'status': 'probe-failure', 'probeFailures': probe, 'productRed': []}
    need(labeled('language-and-seed', '新对话' if language == 'zh' else 'New chat'), 'language-not-proven')
    seed = one('seed')
    seed_id, title = seed.get('sid'), seed.get('title')
    seed_state = state('seed-visible')
    seed_record = record(seed_state, seed_id, 'seed-api-db-missing')
    need(bool(title) and seed_record.get('api', {}).get('title') == title
         and any(row.get('id') == seed_id and row.get('title') == title for row in seed_state.get('listed', [])),
         'seed-list-identity-missing')
    need(bool(title) and any(node.get('text', '').startswith(title) for node in ui.get('language-and-seed', [])),
         'recognizable-existing-chat-not-visible')

    creates, create_requests = matches(events, 'created', source='android', status=201), matches(events, 'create', source='android')
    need(len(creates) == len(create_requests) == 1, 'android-session-create-not-unique')
    created = creates[0] if creates else {}
    sid, create_xid = created.get('sid'), created.get('xid')
    need(bool(sid and create_xid) and any(req.get('xid') == create_xid and req.get('path') == '/api/sessions'
         and req.get('method') == 'POST' for req in requests)
         and bool(create_requests) and create_requests[0].get('xid') == create_xid,
         'created-session-id-not-observed')
    final_stage = FINAL[kind]
    final = state(final_stage)
    final_event = one('inventory', stage=final_stage)
    target = record(final, sid, 'created-session-inventory-missing')
    api = target.get('api', {})
    entries = target.get('sessionEntries', [])
    receipts = [entry.get('data', {}) for entry in entries if entry.get('customType') == 'bangent_prompt']
    turns = [entry.get('message', []) for entry in entries if entry.get('type') == 'message']

    def restored(frame):
        if frame in ui:
            product(draft(frame, OTHER), 'draft-not-restored:' + frame)

    def no_prompt(result, proof, label):
        if result:
            persisted = any(entry['type'] == 'message' or entry.get('customType') == 'bangent_prompt'
                            for entry in result['sessionEntries'])
            product(result['db']['prompted'] == 0 and not result['api']['receipts'] and not result['api']['messages']
                    and result['api']['running'] is False and not persisted, label)
            seed_calls = [call for call in proof['calls'] if call[1:] == ['fake-1', 'user', digest(title or '')]]
            need(len(seed_calls) == 1, label + ':seed-model-observation-missing')
            if seed_calls:
                product(len(proof['calls']) == 1, label + ':unexpected-model-call')

    if kind in ('C', 'CB'):
        held = one('hold', channel='create', sid=sid, xid=create_xid)
        pending = state('create-held')
        pending_record = record(pending, sid, 'pending-create-api-db-not-observed')
        need(bool(held) and held.get('seq', 0) < one('inventory', stage='create-held').get('seq', 0),
             'create-response-not-held')
        boundary = create_return(events, sid, create_xid) or {}
        need(bool(boundary and held) and one('inventory', stage='create-held').get('seq', 0) < boundary.get('seq', 0),
             'create-boundary-not-resolved')
        no_prompt(pending_record, pending, 'held-create-session-was-prompted')
        no_prompt(target, final, 'create-only-session-was-prompted')
        final_seed = record(final, seed_id, 'seed-draft-after-create-not-observed')
        saved = one('draft-persisted', sid=seed_id, draft=digest(OTHER))
        need(saved and saved.get('seq', 0) < final_event.get('seq', 0), 'seed-draft-save-not-observed')
        if final_seed:
            product(final_seed['api']['draftHash'] == digest(OTHER), 'seed-draft-not-persisted')
        if kind == 'CB':
            restored('C-seed-draft-restored')
            back = one('system-back', phase='create-pending')
            need(back.get('result') in ('sessions', 'other-app-page', 'left-app')
                 and back.get('keyboardBefore') is False and back.get('keyboardAfter') is False
                 and held.get('seq', 0) < back.get('seq', 0) < boundary.get('seq', 0),
                 'true-system-back-not-observed')
        else:
            target_title = pending_record.get('api', {}).get('title')
            target_path = f'/api/sessions/{sid}'
            need(bool(title and target_title and sid and seed_id and title != target_title and sid != seed_id)
                 and api.get('title') == target_title and final_seed.get('api', {}).get('title') == title
                 and set(pending.get('records', {})) == set(final.get('records', {})) == {seed_id, sid},
                 'competing-chat-identities-not-distinct')
            post = android_request(events, create_xid, '/api/sessions', 'POST')
            held_inventory = one('inventory', stage='create-held')
            resume = single(events, 'resume', channel='create')
            wire = single(events, 'wire', channel='create')
            release = single(events, 'release')
            identity = dict(xid=create_xid, sid=sid, source='android')
            need(ordered(post, single(events, 'create'), single(events, 'forward', xid=create_xid),
                         created, single(events, 'hold', channel='create'), held_inventory)
                 and ordered(held_inventory, release, resume, wire) and wire == boundary
                 and all(identity.items() <= row.items() for row in (held, resume, wire))
                 and not matches(events, 'closed', channel='create')
                 and not any(req['seq'] <= wire['seq'] and req.get('path') in (target_path, target_path + '/events')
                             for req in requests), 'late-create-wire-chain-not-proven')

            def page(label):
                item = single(events, 'frame', name=label)
                if label not in ui or item.get('activity') != MAIN:
                    return 'unknown'
                return page_identity(roots.get(label), MAIN, title, target_title)

            before, hidden = FRAMES['C'][:2]
            pre_release = state('C-seed-draft-held')
            saved_seed = record(pre_release, seed_id, 'competing-draft-inventory-missing')
            if saved_seed:
                need(saved_seed['api']['draftHash'] == saved_seed['db']['draftHash'] == digest(OTHER)
                     and saved_seed['api']['title'] == title and saved_seed['api']['receipts'] == [seed.get('rid')],
                     'competing-draft-inventory-unproven')
            seed_snapshot = c_snapshot(events, seed_id, title or '', held_inventory, '', [seed.get('rid')])
            sent = single(events, 'draft', sid=seed_id, source='android', draft=digest(OTHER))
            write_xid = sent.get('xid')
            need(bool(seed.get('rid')) and ordered(seed_snapshot,
                 android_request(events, write_xid, f'/api/sessions/{seed_id}/draft', 'PUT'), sent,
                 single(events, 'forward', xid=write_xid, sid=seed_id),
                 single(events, 'draft-ack', xid=write_xid, sid=seed_id, draft=digest(OTHER), status=200), saved,
                 frame_events.get(before), frame_events.get(hidden), single(events, 'inventory', stage='C-seed-draft-held'), release)
                 and all(page(label) == 'seed' and draft(label, OTHER) for label in (before, hidden))
                 and frame_events[hidden].get('keyboard') is False, 'competing-chat-before-return-unproven')

            consumed = create_consumption(events, boundary, sid, target_title)
            need(ordered(consumed, single(events, 'capture-start', name=LATE_FRAMES[1])),
                 'late-create-android-consumption-unproven')
            previous = boundary
            pages = []
            for label in LATE_FRAMES:
                start_capture = single(events, 'capture-start', name=label)
                item = single(events, 'frame', name=label)
                observed = single(events, 'late-create-page', name=label)
                actual = page(label)
                pages.append(actual)
                need(ordered(previous, start_capture, item, observed) and start_capture['ms'] < item['ms']
                     and observed.get('boundarySeq') == boundary.get('seq') and observed.get('frameSeq') == item['seq']
                     and observed.get('xid') == create_xid and observed.get('sid') == sid and observed.get('seed') == seed_id
                     and actual in ('seed', 'created') and observed.get('page') == actual
                     and observed.get('displayedSid') == (seed_id if actual == 'seed' else sid),
                     'late-create-page-identity-not-proven:' + label)
                previous = observed
            if all(label in frame_events for label in LATE_FRAMES):
                need(all(len({frame_events[label].get(key) for label in LATE_FRAMES}) == len(LATE_FRAMES)
                         for key in ('filename', 'xml')), 'late-create-reused-capture')
            result_page = pages[-1]
            if pages[0] == 'seed':
                need(draft(LATE_FRAMES[0], OTHER), 'late-create-initial-seed-draft-unproven')
            need(pages[1] == result_page and (result_page != 'seed' or pages[0] == 'seed'),
                 'late-create-page-not-stable')
            for label in LATE_FRAMES[1:]:
                expected = ('ack: ' + (title or '') if result_page == 'seed'
                            else 'Say hello' if language == 'en' else '打个招呼')
                need(labeled(label, expected) and draft(label, OTHER if result_page == 'seed' else ''),
                     'late-create-chat-content-unproven:' + label)

            first_back = frame_events.get('C-first-back')
            listed = frame_events.get('C-returned-to-list')
            restored_frame = frame_events.get('C-seed-draft-restored')
            reopened = c_snapshot(events, seed_id, title or '', listed, OTHER, [seed.get('rid')])
            need(ordered(previous, single(events, 'late-create-back'), first_back, listed, reopened,
                         restored_frame, final_event, finish)
                 and page('C-first-back') == ('seed' if result_page == 'created' else 'sessions')
                 and page('C-returned-to-list') == 'sessions' and page('C-seed-draft-restored') == 'seed',
                 'late-create-back-stack-or-reopen-unproven')
            if page('C-seed-draft-restored') == 'seed' and reopened:
                restored('C-seed-draft-restored')
            if result_page == 'created':
                need(draft('C-first-back', OTHER) and labeled('C-first-back', 'ack: ' + (title or '')),
                     'late-create-seed-behind-created-unproven')
                if not probe:
                    product(False, 'late-create-took-over-competing-chat')
    elif kind == 'D':
        sent = one('draft', source='android', sid=sid, draft=digest(FIRST))
        ack = one('draft-ack', sid=sid, draft=digest(FIRST), status=200, xid=sent.get('xid'))
        need(bool(sent and ack), 'unsent-draft-relay-save-not-proven')
        listing_state = state('D-list-state')
        stored = record(listing_state, sid, 'unsent-draft-api-db-missing')
        display_title = stored.get('api', {}).get('title')
        listing = roots.get('D-list-after-return')
        list_event = one('frame', name='D-list-after-return')
        returned = one('returned-to-list', target=sid)
        stage = one('inventory', stage='D-list-state')
        listing_rows = listing_state.get('listed', [])
        valid = (bool(stored and ack and returned and list_event and stage)
                 and ack['seq'] < returned['seq'] < list_event['seq'] < stage['seq']
                 and list_page(listing, language) and 'D-list-after-return' in ui
                 and ('All projects' if language == 'en' else '所有项目') in node_labels(listing)
                 and 'nextCursor' in listing_state and listing_state['nextCursor'] is None
                 and display_title != title and len(chat_rows(listing, title)) == 1
                 and any(row['id'] == seed_id and row['title'] == title for row in listing_rows)
                 and all(row['id'] in (sid, seed_id) for row in listing_rows))
        need(valid, 'unsent-draft-list-observation-incomplete')
        if stored:
            product(stored['db']['draftHash'] == digest(FIRST), 'unsent-first-draft-not-stored')
        if valid:
            listed = next((row for row in listing_rows if row['id'] == sid), None)
            rows = chat_rows(listing, display_title)
            if not listed and not rows:
                product(False, 'unsent-first-draft-not-findable-in-chat-list')
            else:
                need((not listed or listed['title'] == display_title) and len(rows) == 1,
                     'unsent-draft-api-ui-list-identity-unproven')
                reopened = one('frame', name='D-first-draft-reopened')
                linked = (bool(reopened) and 'D-first-draft-reopened' in ui and labeled('D-first-draft-reopened', display_title)
                          and node_labels(roots['D-first-draft-reopened']).intersection(COMPOSER)
                          and android_snapshot(sid, stage['seq'], reopened['seq']))
                need(linked, 'listed-unsent-session-was-not-reopened')
                if linked:
                    product(draft('D-first-draft-reopened', FIRST), 'first-draft-not-restored-after-reopen')
        restored('D-existing-draft-after-reopen')
        no_prompt(stored, listing_state, 'unsent-list-session-was-prompted')
        no_prompt(target, final, 'unsent-session-was-prompted')
        if sid:
            product(not matches(events, 'prompt', sid=sid), 'unsent-case-submitted-a-prompt')
    else:
        prompts = matches(events, 'prompt', source='android', sid=sid, plain=True)
        need(bool(prompts), 'physical-send-not-received-by-relay')
        prompt = prompts[0] if prompts else {}
        rid, xid, text_hash = prompt.get('rid'), prompt.get('xid'), prompt.get('text')
        need(bool(rid and xid) and len({row.get('rid') for row in prompts}) == 1, 'submission-request-id-not-stable')
        need(any(req.get('xid') == xid and req.get('path') == f'/api/sessions/{sid}/prompt'
                 and req.get('method') == 'POST' for req in requests), 'prompt-request-not-linked')
        need(one('physical-send-tap'), 'physical-send-tap-missing')
        if kind == 'I':
            held = one('hold', channel='request', sid=sid, rid=rid, xid=xid)
            closed = one('closed', channel='request', sid=sid, rid=rid, xid=xid)
            need(bool(held and closed) and held.get('seq', 0) < closed.get('seq', 0)
                 and closed.get('reason') in ('client-eof', 'socket-error'), 'unreceived-request-socket-boundary-missing')
            need(not one('forward', sid=sid, rid=rid, xid=xid), 'withheld-request-was-forwarded')
            held_state = state('I-request-held')
            held_record = record(held_state, sid, 'withheld-request-initial-state-missing')
            no_prompt(held_record, held_state, 'withheld-request-entered-session-while-held')
            no_prompt(target, final, 'unreceived-request-entered-session')
            need(bool(held and closed) and held.get('seq', 0)
                 < one('inventory', stage='I-request-held').get('seq', 0) < closed.get('seq', 0),
                 'withheld-request-state-order-not-proven')
            if final and text_hash:
                product(not any(call[3] == text_hash for call in final['calls']), 'unreceived-request-ran-model')
            need(bool(closed) and closed.get('seq', 0) < final_event.get('seq', 0),
                 'withheld-final-state-precedes-disconnect')
            restored('I-seed-new-draft-restored')
        else:
            need(one('forward', sid=sid, rid=rid, xid=xid), 'prompt-forward-not-observed')
            need(one('ack', sid=sid, rid=rid, xid=xid, status=200, disposition='started'), 'http-acceptance-not-proven')
            receipt = one('receipt', sid=sid, rid=rid, started=True)
            sse_xid = receipt.get('xid')
            need(bool(receipt) and any(req.get('xid') == sse_xid and req.get('path') == f'/api/sessions/{sid}/events'
                                      for req in requests), 'pi-sse-receipt-not-linked')
            need(any(row.get('requestId') == rid and row.get('disposition') == 'started' for row in receipts)
                 and rid in api.get('receipts', []), 'request-id-api-session-file-receipt-missing')
            need(is_digest(target.get('fileSha256')), 'session-file-digest-missing')
            computed = one('model-computed', sid=sid, rid=rid, text=text_hash, role='user', model='fake-1')
            calls = [call for call in final.get('calls', []) if len(call) > 3 and call[3] == text_hash]
            need(bool(computed and calls), 'actual-model-execution-not-proven')
            if computed and calls:
                need(computed.get('replyId') == f'fake-reply-{calls[0][0]}' and calls[0][1:3] == ['fake-1', 'user'],
                     'model-call-request-id-link-missing')
                product(len(calls) == 1, 'prompt-model-execution-count-not-one')
            need(one('run-settled', sid=sid, rid=rid), 'model-run-not-settled')
            need(bool(api.get('messages')) and bool(turns), 'session-messages-not-observed')
            if api and turns:
                product(api.get('running') is False, 'session-still-running')
                product(turns == api.get('messages'), 'api-session-file-messages-disagree')
                product(sum(turn[:2] == ['user', text_hash] for turn in turns) == 1
                        and sum(bool(turn) and turn[0] == 'assistant' for turn in turns) == 1,
                        'session-does-not-have-one-user-and-assistant-turn')
            need(one('run-settled', sid=sid, rid=rid).get('seq', 0) < final_event.get('seq', 0),
                 'final-state-precedes-run-completion')
            def captured(label):
                item = single(events, 'frame', name=label)
                start = single(events, 'capture-start', name=label)
                if (label in ui and item.get('activity') == MAIN and item.get('pid') == pid
                        and ordered(start, item) and start['ms'] < item['ms']):
                    return item
                return {}

            def editor(label):
                values = [n.get('text') for n in ui.get(label, []) if n.get('class') == 'android.widget.EditText']
                if (captured(label) and len(values) == 1 and isinstance(values[0], str)
                        and labeled(label, COMPOSER[language == 'zh'])):
                    return values[0]
                return None

            def saved_write(session, text):
                path = f'/api/sessions/{session}/draft'
                fields = dict(sid=session, draft=digest(text))
                write = single(events, 'draft', source='android', **fields)
                key = write.get('xid')
                request = android_request(events, key, path, 'PUT')
                wire = single(events, 'wire', channel='draft', xid=key, **fields)
                if ordered(request, write, single(events, 'forward', xid=key, **fields),
                           single(events, 'draft-ack', status=200, xid=key, **fields), wire):
                    return request, wire
                return {}, {}

            def complete_turn(messages):
                return (isinstance(messages, list) and all(valid_turn(row) for row in messages)
                        and [row for row in messages if row[0] != 'system'] == [
                            ['user', digest(FIRST), None, None, None],
                            ['assistant', digest('ack: ' + FIRST), 'fake', 'fake-1', 'stop']])

            before = kind + '-before-send'
            pid = frame_events.get(before, {}).get('pid')
            frames = [item for item in matches(events, 'frame') if item.get('seq', -1) >= frame_events.get(before, {}).get('seq', 0)]
            same_process = need(isinstance(pid, str) and re.fullmatch('[1-9][0-9]*', pid)
                                and all(item.get('pid') == pid for item in frames), 'same-android-process-unproven')
            need(all(len({item.get(key) for item in frames}) == len(frames) for key in ('filename', 'xml')),
                 'reused-journey-frame')
            path = f'/api/sessions/{sid}'
            post = android_request(events, xid, path + '/prompt', 'POST')
            forward = single(events, 'forward', sid=sid, rid=rid, xid=xid)
            ack = single(events, 'ack', sid=sid, rid=rid, xid=xid, status=200, disposition='started')
            http_hold = single(events, 'hold', channel='http', sid=sid, rid=rid, xid=xid)
            leave = single(events, 'leave-touch-start', sid=sid, case=kind)
            left = single(events, 'left-sending-chat', sid=sid, case=kind)
            released = single(events, 'release')
            model_release = single(events, 'model-release')
            settled = single(events, 'run-settled', sid=sid, rid=rid)
            initial_put, initial_wire = saved_write(sid, FIRST)
            initial_stage = kind + '-first-draft-saved'
            initial = record(state(initial_stage), sid, 'saved-first-draft-inventory-missing')
            opened = c_snapshot(events, sid, 'Untitled', single(events, 'wire', channel='create', sid=sid, xid=create_xid), '', [])
            initial_ok = need(bool(initial and same_process and sid != seed_id and rid and rid != seed.get('rid'))
                 and initial['db']['draftHash'] == initial['api']['draftHash'] == digest(FIRST)
                 and initial['db']['prompted'] == 0 and initial['api']['receipts'] == [] and not initial['api']['messages']
                 and initial['api']['running'] is False and opened.get('running') is False and opened.get('messages') == []
                 and ordered(created, single(events, 'wire', channel='create', sid=sid, xid=create_xid), opened,
                             initial_put, initial_wire, single(events, 'draft-persisted', sid=sid, draft=digest(FIRST)),
                             single(events, 'inventory', stage=initial_stage), captured(before), single(events, 'send-touch-start'),
                             post, prompt, forward, ack, http_hold)
                 and editor(before) == FIRST and labeled(before, 'Untitled') and text_hash == digest(FIRST)
                 and is_digest(prompt.get('body')) and len(matches(events, 'prompt')) == 1
                 and ordered(single(events, 'send-touch-start'), single(events, 'physical-send-tap'), leave, left),
                 'saved-first-draft-before-single-submit-unproven')
            subscription = android_request(events, sse_xid, path + '/events')
            stream = single(events, 'stream', sid=sid, xid=sse_xid, status=200)
            stream_ok = need(ordered(opened, subscription, single(events, 'forward', sid=sid, xid=sse_xid), stream, receipt)
                 and subscription.get('lastEventIdHash') == opened.get('cursorHash')
                 and ordered(subscription, post, receipt) and receipt == single(events, 'receipt', sid=sid)
                 and receipt.get('recordType') == 'bangent_prompt_taken' and is_digest(receipt.get('packetHash'))
                 and is_digest(receipt.get('eventIdHash')) and receipt['eventIdHash'] != digest('')
                 and [row for row in requests if row.get('path') == path + '/events' and row['seq'] < left.get('seq', 0)] == [subscription],
                 'submission-live-stream-not-linked')
            fresh_snapshots = matches(events, 'request', source='android', method='GET', path=path)
            expected_reads = 4 if kind == 'H' else 2
            reads_ok = need(len(fresh_snapshots) == len(matches(events, 'snapshot', sid=sid))
                            == len(matches(events, 'wire', channel='snapshot', sid=sid)) == expected_reads
                            and len([r for r in fresh_snapshots if r['seq'] < left.get('seq', 0)]) == 1,
                            'unexpected-or-missing-target-snapshot')
            proof_rid = [{'requestId': rid, 'disposition': 'started'}]
            need(receipts == proof_rid and api.get('receipts') == [rid] and complete_turn(turns)
                 and target.get('db', {}).get('prompted') == 1, 'single-accepted-transcript-unproven')
            need(len(matches(events, 'model-computed')) == 1 and len(final.get('calls', [])) == 2
                 and sum(call[1:] == ['fake-1', 'user', digest(title or '')] for call in final.get('calls', [])) == 1
                 and ordered(prompt, computed, model_release, settled, final_event, finish)
                 and model_release['ms'] - computed['ms'] < 45000, 'single-model-run-or-release-unproven')

            other_put, other_wire = saved_write(seed_id, OTHER)
            other_saved = single(events, 'draft-persisted', sid=seed_id, draft=digest(OTHER))
            other_first, other_restored = kind + '-other-chat-new-draft', kind + '-other-chat-draft-restored'
            other_open = c_snapshot(events, seed_id, title or '', left, '', [seed.get('rid')])
            other_reopen = c_snapshot(events, seed_id, title or '', captured(other_first), OTHER, [seed.get('rid')])
            other_record = record(final, seed_id, 'other-chat-inventory-unproven')
            need(ordered(left, other_open, other_put, other_wire, other_saved, captured(other_first), other_reopen,
                         captured(other_restored), final_event), 'other-chat-write-and-reopen-unproven')
            for label in (other_first, other_restored):
                if need(editor(label) is not None and labeled(label, title) and labeled(label, 'ack: ' + (title or '')),
                        'other-chat-identity-unproven:' + label):
                    product(editor(label) == OTHER, 'draft-not-restored:' + label)
            if other_record:
                product(other_record['api']['draftHash'] == digest(OTHER), 'other-chat-draft-lost')

            def observed_reply(label, after, expected, contradiction, reopen=True):
                boundary = after
                if reopen:
                    listing = label + '-list'
                    touch = single(events, 'reopen-touch', name=label, titleHash=digest(FIRST))
                    boundary = c_snapshot(events, sid, FIRST, touch, expected, [rid])
                    snap = single(events, 'snapshot', xid=boundary.get('xid'))
                    next_get = next((r for r in fresh_snapshots if ordered(touch, r)), {})
                    valid = (ordered(after, captured(listing), touch, single(events, 'capture-start', name=label))
                             and next_get.get('xid') == boundary.get('xid') and ordered(next_get, boundary)
                             and list_page(roots.get(listing), language) and len(chat_rows(roots.get(listing), FIRST)) == 1
                             and boundary.get('running') is False and complete_turn(boundary.get('messages'))
                             and snap.get('messages') == boundary.get('messages') and snap.get('running') is False)
                    if not need(valid, 'fresh-reopen-snapshot-unproven:' + label):
                        boundary = {}
                previous = touch if reopen else after
                for index in range(3):
                    sample = label if not index else f'{label}-retry-{index}'
                    item = captured(sample)
                    if not need(ordered(previous, single(events, 'capture-start', name=sample), item), 'reply-sample-order:' + sample):
                        return {}
                    previous = item
                    if not labeled(sample, 'ack: ' + FIRST):
                        continue
                    value = editor(sample)
                    if reopen and boundary:
                        need(ordered(boundary, item), 'fresh-reopen-snapshot-unproven:' + label)
                    if need(ordered(boundary, item) and value is not None and labeled(sample, FIRST)
                            and not labeled(sample, 'Stop' if language == 'en' else '停止')
                            and labeled(sample, 'Copy prompt' if language == 'en' else '复制提示词'),
                            'loaded-reply-or-editor-unproven:' + label):
                        if flow_ok:
                            if expected == FIRST and value not in ('', FIRST):
                                product(False, 'unexpected-draft-on-accepted-reopen:' + label)
                            else:
                                product(value == ('' if expected == FIRST else expected), contradiction)
                    return item
                need(False, 'loaded-reply-or-editor-unproven:' + label)
                return {}

            if kind == 'H':
                held_state = state('H-confirmations-held')
                held_record = record(held_state, sid, 'held-confirmations-api-db-missing')
                need(rid in held_record.get('api', {}).get('receipts', []), 'held-confirmations-api-receipt-missing')
                need(any(row.get('customType') == 'bangent_prompt' and row['data'] ==
                         {'requestId': rid, 'disposition': 'started'} for row in held_record.get('sessionEntries', [])),
                     'held-confirmations-pi-receipt-missing')
                held_inventory = single(events, 'inventory', stage='H-confirmations-held')
                held_ui = captured('H-both-confirmations-withheld')
                flow_ok = need(initial_ok and stream_ok and held_record and held_record['api']['receipts'] == [rid]
                     and held_record['api']['running'] is True and held_record['api']['draftHash'] == digest(FIRST)
                     and [e['data'] for e in held_record['sessionEntries'] if e.get('customType') == 'bangent_prompt'] == proof_rid
                     and ordered(held_inventory, held_ui, leave, left, other_saved, model_release, settled, released)
                     and editor('H-both-confirmations-withheld') == FIRST and ordered(computed, held_inventory)
                     and not any(r['seq'] < released['seq'] for r in fresh_snapshots[1:]),
                     'held-first-request-identity-unproven')
                for channel, channel_xid in (('http', xid), ('sse', sse_xid)):
                    held = single(events, 'hold', channel=channel, sid=sid, rid=rid, xid=channel_xid)
                    closed = single(events, 'closed', channel=channel, sid=sid, rid=rid, xid=channel_xid)
                    flow_ok &= need(ordered(ack if channel == 'http' else receipt, held, held_inventory, held_ui,
                                           leave, closed, model_release, released)
                                    and closed.get('reason') in ('client-eof', 'socket-error')
                                    and closed['ms'] - post.get('ms', 0) < 30000,
                                    channel + '-confirmation-socket-boundary-missing')
                    need(ordered(held, held_inventory, closed), channel + '-held-state-order-not-proven')
                    flow_ok &= need(not matches(events, 'wire', channel=channel)
                                    and not matches(events, 'resume', channel=channel), channel + '-confirmation-reached-client')
                first_return = observed_reply('H-return-to-submitted-chat', captured(other_restored), FIRST,
                                              'accepted-message-resurfaced-as-draft')
                second_return = observed_reply('H-second-return', first_return, FIRST, 'accepted-message-resurfaced-as-draft')
                old = record(state('H-before-replacement'), sid, 'before-replacement-inventory-unproven')
                replace = single(events, 'replace-touch', draft=digest(FRESH))
                new_put, new_wire = saved_write(sid, FRESH)
                replacement = captured('H-new-draft-after-return')
                need(bool(old) and old['api']['receipts'] == [rid] and complete_turn(old['api']['messages'])
                     and old['api']['draftHash'] == old['db']['draftHash'] == digest(FIRST)
                     and ordered(second_return, single(events, 'inventory', stage='H-before-replacement'), replace,
                                 new_put, new_wire, single(events, 'draft-persisted', sid=sid, draft=digest(FRESH)), replacement)
                     and editor('H-new-draft-after-return') == FRESH and labeled('H-new-draft-after-return', 'ack: ' + FIRST),
                     'old-to-new-draft-replacement-unproven')
                last = observed_reply('H-new-draft-after-reopen', replacement, FRESH, 'draft-not-restored:H-new-draft-after-reopen')
                writes = [initial_put, post, other_put, new_put]
                expected_final = FRESH
            else:
                http = single(events, 'wire', channel='http')
                sse = single(events, 'wire', channel='sse')
                need(http == one('wire', channel='http', sid=sid, rid=rid, xid=xid) and http, 'normal-http-response-not-delivered')
                need(sse == one('wire', channel='sse', sid=sid, rid=rid, xid=sse_xid) and sse, 'normal-sse-receipt-not-delivered')
                clear, cleared = saved_write(sid, '')
                running = captured('S-running')
                running_start = single(events, 'capture-start', name='S-running')
                resumed = single(events, 'resume', channel='http', sid=sid, rid=rid, xid=xid)
                flow_ok = need(initial_ok and stream_ok and reads_ok and ordered(receipt, sse, clear, cleared, running_start,
                               running, released, resumed, http, model_release, settled, leave)
                               and ordered(http_hold, running_start) and ordered(computed, running_start)
                               and http['ms'] - post['ms'] < 22000 and not matches(events, 'closed', channel='http')
                               and all(sse.get(k) == receipt.get(k) for k in ('sid', 'xid', 'rid', 'recordType', 'packetHash', 'eventIdHash'))
                               and (http.get('sid'), http.get('rid'), http.get('xid')) == (sid, rid, xid),
                               'live-receipt-clear-before-http-unproven')

                def lifecycle(record_type):
                    source = single(events, 'lifecycle', recordType=record_type, sid=sid, xid=sse_xid)
                    wire = single(events, 'wire', channel='lifecycle', recordType=record_type, sid=sid, xid=sse_xid)
                    origin = prompt if record_type == 'agent_start' else model_release
                    if (ordered(stream, source, wire) and ordered(origin, source, wire)
                            and is_digest(source.get('packetHash')) and is_digest(source.get('eventIdHash'))
                            and source['eventIdHash'] != digest('') and source['packetHash'] == wire.get('packetHash')
                            and source['eventIdHash'] == wire.get('eventIdHash')):
                        return wire
                    return {}

                started, stopped = lifecycle('agent_start'), lifecycle('agent_settled')
                flow_ok &= need(ordered(prompt, started, running_start, model_release, stopped, leave)
                                and len(matches(events, 'lifecycle', sid=sid)) == 2
                                and len({r.get('eventIdHash') for r in (sse, started, stopped)}) == 3
                                and not matches(events, 'wire', channel='lifecycle', recordType='bangent_reset'),
                                'same-stream-agent-start-and-settle-unproven')
                need(editor('S-running') == '' and labeled('S-running', 'Running' if language == 'en' else '运行中')
                     and labeled('S-running', 'Stop' if language == 'en' else '停止') and not labeled('S-running', 'ack: ' + FIRST),
                     'live-android-running-state-unproven')
                in_place = observed_reply('S-in-place-reply', stopped, '', 'normal-send-left-text-in-composer', reopen=False)
                need(ordered(in_place, leave), 'normal-user-message-or-reply-not-visible-in-place')
                last = observed_reply('S-normal-reply', captured(other_restored), '', 'normal-reopen-left-text-in-composer')
                writes = [initial_put, post, clear, other_put]
                expected_final = ''
            need(ordered(last, final_event), 'last-reopen-before-inventory-unproven')
            actual = [r for r in matches(events, 'request') if r.get('method') != 'GET' and r.get('path', '').startswith('/api/sessions/')]
            need(actual == writes and all(len(matches(events, event)) == 3 for event in ('draft', 'draft-ack'))
                 and len(matches(events, 'wire', channel='draft')) == 3 and not matches(events, 'other-write'),
                 'session-write-sequence-unproven')
            if api and (kind == 'S' or saved_write(sid, FRESH)[1]):
                product(api['draftHash'] == digest(expected_final), 'final-target-draft-mismatch')

    return {'status': 'probe-failure' if probe else 'product-red' if red else 'pass',
            'probeFailures': probe, 'productRed': red}


def evaluate_selection(out, selection, qa_sha):
    report = {'qaSha': qa_sha, 'selection': selection, 'cases': {}, 'probeFailures': [], 'productRed': []}
    try:
        cases = selected_cases(selection)
    except ValueError:
        cases = []
        report['probeFailures'].append('invalid-selection')
    source_path = out / 'source.tsv'
    if not source_path.is_file():
        report['probeFailures'].append('source.tsv-missing')
    else:
        source = read_source(source_path)
        if (source.get('qa') != qa_sha or not PINS.items() <= source.items() or source.get('verified-pristine') != 'true'
                or not all(re.fullmatch(r'[0-9a-f]{40}', source.get(key, '')) for key in ('qa', 'qa-tree', 'phase4', 'phase3', 'phase2', 'phase1', 'prior-qa', 'join'))
                or not is_digest(source.get('archive-sha256'))):
            report['probeFailures'].append('source-provenance-mismatch')
        installed_path = out / 'installed.json'
        if not installed_path.is_file():
            report['probeFailures'].append('installed-device-proof-missing')
        else:
            installed = json.loads(installed_path.read_text())
            if installed.get('sdk') != 35 or installed.get('abi') != 'x86_64' or installed.get('kvm') is not True:
                report['probeFailures'].append('api35-kvm-device-not-proven')
            if not re.fullmatch(r'[0-9a-f]{64}', source.get('debug-apk-sha256', '')) or source.get('debug-apk-sha256') != installed.get('apkSha256') or installed.get('apkSha256') != installed.get('deviceSha256'):
                report['probeFailures'].append('installed-apk-sha-mismatch')
    for name in cases:
        directory = out / name
        try:
            if login_observations(directory):
                events = [json.loads(line) for line in (directory / 'timeline.jsonl').read_text().splitlines() if line]
                result = evaluate_case(name, events, directory)
            else:
                result = unresolved()
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            result = {'status': 'probe-failure', 'probeFailures': ['timeline-or-artifact-invalid'], 'productRed': []}
        report['cases'][name] = result
        report['probeFailures'].extend(f'{name}:{issue}' for issue in result['probeFailures'])
        report['productRed'].extend(f'{name}:{issue}' for issue in result['productRed'])
    report['status'] = 'pass' if not report['probeFailures'] and not report['productRed'] else 'fail'
    return report


def self_test():
    from first_host_test import gate_test
    gate_test()


def main(argv):
    if len(argv) in (2, 3) and argv[0] == '--source':
        manifest = source_manifest(argv[1])
        if len(argv) == 3:
            source = read_source(Path(argv[2]))
            if not manifest.items() <= source.items() or source.get('verified-pristine') != 'true' or not is_digest(source.get('archive-sha256')):
                raise ValueError('Run pristine preparation for this exact QA head before smoke or install')
        for key, value in manifest.items():
            print(f'{key}\t{value}')
        return 0
    if argv == ['--self-test']:
        self_test()
        return 0
    if len(argv) != 4 or argv[3] != '--save':
        print('Usage: first_check.py OUT SELECTION QA_SHA --save | --self-test', file=sys.stderr)
        return 2
    out, selection, qa_sha = Path(argv[0]), argv[1], argv[2]
    out.mkdir(parents=True, exist_ok=True)
    try:
        report = evaluate_selection(out, selection, qa_sha)
    except Exception as failure:
        traceback.print_exc()
        report = {'qaSha': qa_sha, 'selection': selection, 'status': 'fail',
                  'probeFailures': ['validator-error:' + type(failure).__name__], 'productRed': [], 'cases': {}}
    if (device_status := os.environ.get('FIRST_DEVICE_STATUS', '0')) != '0':
        report['status'] = 'fail'
        report['probeFailures'].append('device-command-exit:' + device_status)
    (out / 'verdict.json').write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if report['status'] == 'pass' else 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
