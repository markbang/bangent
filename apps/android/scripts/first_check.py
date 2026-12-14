#!/usr/bin/env python3
"""Validate API 35 first-chat runs using retained UI, state and transport observations."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import sys
import traceback
from xml.etree import ElementTree as ET

BASE = 'cc32558eecafdd491cf5e3954798395535896af4'
TREE = '3f0c62dd3dfbdd391847115e1345c7b8f5814c59'
KINDS = ('S', 'C', 'CB', 'D', 'I', 'H')
FIRST, OTHER = 'FirstLetter23', 'NextDraft23'
FRAMES = {
    'C': ('C-competing-chat-before-create-return', 'C-competing-chat-ime-hidden', 'C-after-late-create', 'C-seed-draft-restored'),
    'CB': ('C-system-back-pending', 'C-after-reopen-seed-draft', 'C-seed-draft-restored'),
    'D': ('D-unsent-first-letter', 'D-list-after-return', 'D-existing-draft-after-reopen'),
    'I': ('I-before-send', 'I-request-withheld-before-leave', 'I-next-chat-draft', 'I-seed-new-draft-restored'),
    'H': ('H-before-send', 'H-both-confirmations-withheld', 'H-other-chat-new-draft', 'H-other-chat-draft-restored', 'H-return-to-submitted-chat', 'H-new-draft-after-return', 'H-new-draft-after-reopen'),
    'S': ('S-before-send', 'S-other-chat-new-draft', 'S-other-chat-draft-restored', 'S-in-place-reply', 'S-normal-reply'),
}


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


def evaluate_case(name, events, directory=None):
    language, kind = name.split('-')
    probe, red = [], []

    def need(condition, label):
        if not condition:
            probe.append(label)

    def product(condition, label):
        if not condition:
            red.append(label)

    def one(event, **fields):
        rows = matches(events, event, **fields)
        return rows[-1] if rows else {}

    def state(stage=None):
        row = one('inventory', **({'stage': stage} if stage else {}))
        raw = observed_file(directory, row)
        try:
            result = json.loads(raw) if raw else {}
        except (ValueError, TypeError):
            result = {}
        need(isinstance(result.get('records'), dict) and isinstance(result.get('calls'), list)
             and isinstance(result.get('listed'), list), 'inventory-unverifiable:' + str(stage or 'final'))
        return result

    def record(proof, sid, label):
        result = proof.get('records', {}).get(sid, {})
        db, api = result.get('db', {}), result.get('api', {})
        need(bool(sid) and db.get('sessionId') == api.get('sessionId') == sid
             and db.get('prompted') in (0, 1) and isinstance(api.get('running'), bool)
             and isinstance(api.get('receipts'), list) and isinstance(api.get('messages'), list)
             and isinstance(result.get('sessionEntries'), list)
             and isinstance(db.get('draftHash'), str) and isinstance(api.get('draftHash'), str), label)
        if db and api:
            product(db.get('draftHash') == api.get('draftHash'), label + ':draft-api-db-mismatch')
        return result

    need(not matches(events, 'probe-failed') and not matches(events, 'relay-error'), 'case-execution-failed')
    need(matches(events, 'case-finished', name=name), 'case-not-finished')
    need(matches(events, 'backend', provider='pi', model='fake/fake-1'), 'local-pi-fake-not-proven')
    need(all(event.get('seq') == index for index, event in enumerate(events)), 'timeline-sequence-invalid')
    ui, frame_events = {}, {}
    for item in matches(events, 'frame'):
        label = item.get('name')
        frame_events[label] = item
        png = observed_file(directory, item)
        raw = observed_file(directory, item, 'xml', 'xmlSha256')
        need(bool(png and png.startswith(b'\x89PNG\r\n\x1a\n')), 'frame-unverifiable:' + str(label))
        try:
            root = ET.fromstring(raw) if raw else None
        except ET.ParseError:
            root = None
        need(root is not None, 'ui-nodes-unverifiable:' + str(label))
        ui[label] = [node.attrib for node in root.iter('node')
                     if node.get('package') == 'dev.bangent.app'] if root is not None else []
    for label in ('connect-address-entered', 'language-and-seed') + FRAMES[kind]:
        need(label in ui, 'missing-frame:' + label)
        if label in frame_events and label != 'C-system-back-pending':
            need(frame_events[label].get('foreground') == 'app' and ui[label], 'app-not-foreground:' + label)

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
    start, stop, finish = one('listener-started', port=port), one('listener-stopped', port=port), one('case-finished')
    need(bool(start and stop and finish) and start.get('seq', 0) < reverse.get('seq', 0)
         < finish.get('seq', 0) < stop.get('seq', 0), 'relay-lifecycle-incomplete')
    requests = matches(events, 'request', source='android')
    need(bool(requests), 'app-requests-did-not-reach-relay')
    for req in requests:
        need(req.get('localPort') == port and req.get('host') == f'127.0.0.1:{port}'
             and req.get('origin') == origin and req.get('peerHost') == '127.0.0.1'
             and start.get('seq', 0) < req.get('seq', 0) < stop.get('seq', 0), 'app-request-endpoint-mismatch')
    need(any(req.get('path') == '/api/auth/login' and req.get('method') == 'POST' for req in requests),
         'app-login-request-not-observed')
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
    final = state()
    target = record(final, sid, 'created-session-inventory-missing')
    api, db = target.get('api', {}), target.get('db', {})
    entries = target.get('sessionEntries', [])
    receipts = [entry.get('data', {}) for entry in entries if entry.get('customType') == 'bangent_prompt']
    turns = [entry.get('message', []) for entry in entries if entry.get('type') == 'message']

    def restored(frame):
        if frame in ui:
            product(draft(frame, OTHER), 'draft-not-restored:' + frame)

    if kind in ('C', 'CB'):
        held = one('hold', channel='create', sid=sid, xid=create_xid)
        pending = state('create-held')
        record(pending, sid, 'pending-create-api-db-not-observed')
        need(bool(held) and held.get('seq', 0) < one('inventory', stage='create-held').get('seq', 0), 'create-response-not-held')
        need(one('resume', channel='create', sid=sid, xid=create_xid)
             or one('closed', channel='create', sid=sid, xid=create_xid), 'create-boundary-not-resolved')
        if kind == 'C' and 'C-after-late-create' in ui:
            product(bool(title) and labeled('C-after-late-create', title), 'late-create-took-over-competing-chat')
            restored('C-after-late-create')
        if kind == 'CB':
            back = one('system-back', phase='create-pending')
            need(back.get('result') in ('sessions', 'other-app-page', 'left-app')
                 and back.get('keyboardBefore') is False and back.get('keyboardAfter') is False,
                 'true-system-back-not-observed')
        restored('C-seed-draft-restored')
        if kind == 'C':
            before, after = frame_events.get('C-competing-chat-ime-hidden', {}), frame_events.get('C-after-late-create', {})
            boundary = one('resume', channel='create', sid=sid, xid=create_xid) or one('closed', channel='create', sid=sid, xid=create_xid)
            need(bool(before and after and boundary) and before.get('seq', 0) < boundary.get('seq', 0) < after.get('seq', 0),
                 'late-create-ui-order-not-proven')
        if db:
            product(db.get('prompted') == 0 and not receipts and not turns, 'create-only-session-was-prompted')
    elif kind == 'D':
        need(one('draft', source='android', sid=sid, draft=digest(FIRST))
             and one('draft-ack', sid=sid, draft=digest(FIRST), status=200), 'unsent-draft-relay-save-not-proven')
        listing_state = state('D-list-state')
        stored = record(listing_state, sid, 'unsent-draft-api-db-missing')
        if stored.get('db'):
            product(stored['db'].get('draftHash') == digest(FIRST), 'unsent-first-draft-not-stored')
        listed = [row for row in listing_state.get('listed', []) if row.get('id') == sid]
        product(bool(listed), 'unsent-first-draft-not-findable-in-chat-list')
        if listed:
            need('D-first-draft-reopened' in ui, 'listed-unsent-session-was-not-reopened')
            if 'D-first-draft-reopened' in ui:
                product(draft('D-first-draft-reopened', FIRST), 'first-draft-not-restored-after-reopen')
        restored('D-existing-draft-after-reopen')
        if db:
            product(db.get('prompted') == 0, 'unsent-session-was-prompted')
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
            record(held_state, sid, 'withheld-request-initial-state-missing')
            need(bool(held and closed) and held.get('seq', 0)
                 < one('inventory', stage='I-request-held').get('seq', 0) < closed.get('seq', 0),
                 'withheld-request-state-order-not-proven')
            if db and api:
                product(db.get('prompted') == 0 and not receipts and not turns and not api.get('receipts')
                        and not api.get('messages'), 'unreceived-request-entered-session')
                product(not any(len(call) > 3 and call[3] == text_hash for call in final.get('calls', [])),
                        'unreceived-request-ran-model')
            need(bool(closed) and closed.get('seq', 0) < one('inventory').get('seq', 0),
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
            need(isinstance(target.get('fileSha256'), str), 'session-file-digest-missing')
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
            need(one('run-settled', sid=sid, rid=rid).get('seq', 0) < one('inventory').get('seq', 0),
                 'final-state-precedes-run-completion')
            if kind == 'H':
                held_state = state('H-confirmations-held')
                held_record = record(held_state, sid, 'held-confirmations-api-db-missing')
                need(rid in held_record.get('api', {}).get('receipts', []), 'held-confirmations-api-receipt-missing')
                for channel, channel_xid in (('http', xid), ('sse', sse_xid)):
                    held = one('hold', channel=channel, sid=sid, rid=rid, xid=channel_xid)
                    closed = one('closed', channel=channel, sid=sid, rid=rid, xid=channel_xid)
                    need(bool(held and closed) and held.get('seq', 0) < closed.get('seq', 0)
                         and closed.get('reason') in ('client-eof', 'socket-error'), channel + '-confirmation-socket-boundary-missing')
                    need(bool(held and closed) and held.get('seq', 0)
                         < one('inventory', stage='H-confirmations-held').get('seq', 0) < closed.get('seq', 0),
                         channel + '-held-state-order-not-proven')
                    need(not one('wire', channel=channel, sid=sid, rid=rid), channel + '-confirmation-reached-client')
                if 'H-return-to-submitted-chat' in ui:
                    product(labeled('H-return-to-submitted-chat', 'ack: ' + FIRST), 'late-reply-not-visible')
                    product(not draft('H-return-to-submitted-chat', FIRST), 'accepted-message-resurfaced-as-draft')
                restored('H-new-draft-after-reopen')
                restored('H-other-chat-draft-restored')
            else:
                need(one('wire', channel='http', sid=sid, rid=rid, xid=xid), 'normal-http-response-not-delivered')
                need(one('wire', channel='sse', sid=sid, rid=rid, xid=sse_xid), 'normal-sse-receipt-not-delivered')
                restored('S-other-chat-draft-restored')
                if 'S-in-place-reply' in ui:
                    product(labeled('S-in-place-reply', 'ack: ' + FIRST) and labeled('S-in-place-reply', FIRST),
                            'normal-user-message-or-reply-not-visible-in-place')
                    product(not draft('S-in-place-reply', FIRST), 'normal-send-left-text-in-composer')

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
        source = dict(line.split('\t', 1) for line in source_path.read_text().splitlines() if '\t' in line)
        if source.get('qa') != qa_sha or source.get('candidate') != BASE or source.get('candidate-tree') != TREE or source.get('verified-pristine') != 'true':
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
            events = [json.loads(line) for line in (directory / 'timeline.jsonl').read_text().splitlines() if line]
            result = evaluate_case(name, events, directory)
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
