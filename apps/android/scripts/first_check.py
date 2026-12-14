#!/usr/bin/env python3
"""Strictly validate synthetic-evidence API 35 first-chat runs."""
import json
from pathlib import Path
import re
import sys
from hashlib import sha256

BASE = 'cc32558eecafdd491cf5e3954798395535896af4'
TREE = '3f0c62dd3dfbdd391847115e1345c7b8f5814c59'
KINDS = ('S', 'C', 'CB', 'D', 'I', 'H')
FIRST = 'FirstLetter23'
OTHER = 'NextDraft23'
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
    if selection == 'all':
        languages = ('en', 'zh')
    elif selection in ('en', 'zh'):
        languages = (selection,)
    elif re.fullmatch(r'(en|zh)-(C|CB|D|I|H|S)', selection):
        return [selection]
    else:
        raise ValueError('invalid selection')
    return [f'{language}-{kind}' for language in languages for kind in KINDS]


def matches(events, name, **fields):
    return [event for event in events if event.get('event') == name and all(event.get(key) == value for key, value in fields.items())]


def evaluate_case(name, events, directory=None, verify_files=True):
    language, kind = name.split('-')
    probe = []
    red = []

    def need(condition, label):
        if not condition:
            probe.append(label)

    def product(condition, label):
        if not condition:
            red.append(label)

    need(not matches(events, 'probe-failed'), 'case-execution-failed')
    need(matches(events, 'case-finished'), 'case-not-finished')
    need(matches(events, 'backend', provider='pi', model='fake/fake-1'), 'local-pi-fake-not-proven')
    need(matches(events, 'language-visible', language=language), 'language-not-proven')
    need(matches(events, 'seed-visible-reference'), 'recognizable-existing-chat-not-proven')

    creates = matches(events, 'created', source='android', status=201)
    create_requests = matches(events, 'create', source='android')
    need(len(creates) == 1 and len(create_requests) == 1, 'android-session-create-not-unique')
    sid = creates[0].get('sid') if creates else None
    need(bool(sid) and bool(create_requests) and create_requests[0].get('sid') is None, 'created-session-id-not-observed')

    frames = {event.get('name'): event for event in matches(events, 'frame')}
    for frame_name in FRAMES[kind]:
        item = frames.get(frame_name)
        need(item is not None, f'missing-frame:{frame_name}')
        if item and verify_files:
            filename = item.get('filename', '')
            path = Path(directory, filename) if directory and filename else None
            valid = path is not None and path.is_file()
            if valid:
                raw = path.read_bytes()
                valid = raw.startswith(b'\x89PNG\r\n\x1a\n') and sha256(raw).hexdigest() == item.get('sha256')
            need(valid, f'frame-unverifiable:{frame_name}')
            if item.get('foreground') != 'app' and kind != 'CB':
                need(False, f'app-not-foreground:{frame_name}')
    need(matches(events, 'inventory'), 'server-inventory-not-captured')
    inventory = matches(events, 'inventory')[-1] if matches(events, 'inventory') else {}
    records = inventory.get('records', {})
    record = records.get(sid, {}) if sid else {}
    calls = inventory.get('calls', [])
    need(bool(sid) and sid in records, 'created-session-inventory-missing')

    if kind in ('C', 'CB'):
        need(matches(events, 'hold', channel='create', sid=sid), 'create-response-not-held')
        pending = matches(events, 'client-waiting-create', sid=sid)
        need(bool(pending) and pending[-1].get('persisted') is True, 'pending-create-not-persisted')
        if kind == 'C':
            late = matches(events, 'late-create-page', sid=sid)
            need(bool(late), 'late-create-page-not-observed')
            if late:
                product(late[-1].get('page') == 'seed', 'late-create-took-over-competing-chat')
                product(late[-1].get('seedDraftVisible') is True, 'competing-chat-draft-not-visible-after-late-create')
        else:
            backs = matches(events, 'system-back', phase='create-pending')
            need(bool(backs) and backs[-1].get('result') in ('sessions', 'other-app-page', 'left-app')
                 and backs[-1].get('keyboardBefore') is False and backs[-1].get('keyboardAfter') is False,
                 'true-system-back-not-observed')
        product(record.get('prompted') is False, 'create-only-session-was-prompted')
    elif kind == 'D':
        drafts = matches(events, 'draft-persisted', sid=sid, draft=digest(FIRST))
        need(bool(drafts), 'unsent-draft-server-save-not-proven')
        found = matches(events, 'draft-not-user-locatable', sid=sid)
        need(bool(found), 'unsent-draft-list-check-not-recorded')
        if found:
            product(found[-1].get('stored') is True, 'unsent-first-draft-not-stored')
            product(found[-1].get('listed') is True, 'unsent-first-draft-not-findable-in-chat-list')
        product(frames.get('D-existing-draft-after-reopen', {}).get('labels', {}).get(OTHER) is True,
                'existing-chat-draft-not-restored')
        if found and found[-1].get('listed') is True:
            need(False, 'listed-unsent-session-was-not-reopened')
        product(record.get('prompted') is False, 'unsent-session-was-prompted')
        need(not matches(events, 'prompt', sid=sid), 'unsent-case-submitted-a-prompt')
    elif kind == 'I':
        prompts = matches(events, 'prompt', source='android', sid=sid, plain=True)
        need(bool(prompts), 'send-tap-did-not-reach-relay')
        need(matches(events, 'physical-send-tap'), 'physical-send-not-observed')
        need(matches(events, 'client-request-withheld', sid=sid, receivedByServer=False), 'unreceived-request-boundary-not-proven')
        need(matches(events, 'closed', channel='request', sid=sid), 'withheld-client-request-not-closed')
        need(not matches(events, 'forward', sid=sid), 'withheld-request-was-forwarded')
        request_ids = {event.get('rid') for event in prompts}
        need(len(request_ids) == 1 and None not in request_ids, 'unreceived-request-id-not-stable')
        product(record.get('prompted') is False and not record.get('receipts') and not record.get('turns'),
                'unreceived-request-entered-session')
        target_hashes = {event.get('text') for event in prompts}
        product(not any(len(call) > 3 and call[3] in target_hashes for call in calls), 'unreceived-request-ran-model')
        product(frames.get('I-seed-new-draft-restored', {}).get('labels', {}).get(OTHER) is True,
                'other-chat-draft-not-restored')
    else:
        prompts = matches(events, 'prompt', source='android', sid=sid, plain=True)
        need(bool(prompts), 'physical-send-not-received-by-relay')
        request_ids = {event.get('rid') for event in prompts}
        need(len(request_ids) == 1 and None not in request_ids, 'submission-request-id-not-stable')
        rid = next(iter(request_ids), None)
        need(matches(events, 'physical-send-tap'), 'physical-send-not-observed')
        need(matches(events, 'ack', sid=sid, rid=rid, status=200, disposition='started'), 'http-acceptance-not-proven')
        need(matches(events, 'receipt', sid=sid, rid=rid, started=True), 'pi-receipt-not-proven')
        need(matches(events, 'run-settled', sid=sid, rid=rid), 'model-run-not-settled')
        target_hash = prompts[0].get('text') if prompts else None
        matching_calls = [call for call in calls if len(call) > 3 and call[3] == target_hash]
        product(len(matching_calls) == 1, 'prompt-model-execution-count-not-one')
        if len(matching_calls) == 1:
            product(matching_calls[0][1:3] == ['fake-1', 'user'], 'actual-fake-user-model-call-not-proven')
        product(record.get('running') is False, 'session-still-running')
        user_turns = [turn for turn in record.get('turns', []) if len(turn) > 1 and turn[0] == 'user' and turn[1] == target_hash]
        assistant_turns = [turn for turn in record.get('turns', []) if turn and turn[0] == 'assistant']
        product(len(user_turns) == 1 and len(assistant_turns) == 1, 'session-does-not-have-one-user-and-assistant-turn')
        need([rid, 'started'] in record.get('receipts', []), 'request-id-not-in-session-file')
        if kind == 'H':
            need(matches(events, 'service-received-ui-unconfirmed', sid=sid, rid=rid,
                         httpStatus=200, piReceiptIntercepted=True, httpWire=False, sseWire=False),
                 'both-ui-confirmation-channels-not-withheld')
            for channel in ('http', 'sse'):
                need(matches(events, 'closed', channel=channel, sid=sid, rid=rid), f'{channel}-confirmation-not-disconnected')
                need(not matches(events, 'wire', channel=channel, sid=sid, rid=rid), f'{channel}-confirmation-reached-client')
            reopened = matches(events, 'reopened-after-late-receipt', sid=sid)
            need(bool(reopened) and reopened[-1].get('assistantReplyVisible') is True, 'late-receipt-reopen-not-visible')
            if reopened:
                product(reopened[-1].get('firstLetterDraftVisible') is False and reopened[-1].get('draft') != digest(FIRST),
                        'accepted-message-resurfaced-as-draft')
            product(frames.get('H-new-draft-after-reopen', {}).get('labels', {}).get(OTHER) is True,
                    'new-draft-not-restored-after-late-receipt')
        else:
            need(matches(events, 'wire', channel='http', sid=sid, rid=rid), 'normal-http-response-not-delivered')
            need(matches(events, 'wire', channel='sse', sid=sid, rid=rid), 'normal-sse-receipt-not-delivered')
            visible = matches(events, 'S-in-place-reply', sid=sid)
            need(bool(visible), 'normal-reply-not-observed-before-leaving')
            if visible:
                product(visible[-1].get('userVisible') is True and visible[-1].get('assistantReplyVisible') is True,
                        'normal-user-message-or-reply-not-visible-in-place')
                product(visible[-1].get('draftVisible') is False, 'normal-send-left-text-in-composer')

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
            if source.get('debug-apk-sha256') != installed.get('apkSha256') or installed.get('apkSha256') != installed.get('deviceSha256'):
                report['probeFailures'].append('installed-apk-sha-mismatch')
    for name in cases:
        directory = out / name
        path = directory / 'timeline.jsonl'
        events = []
        try:
            events = [json.loads(line) for line in path.read_text().splitlines() if line]
        except (OSError, json.JSONDecodeError):
            report['probeFailures'].append(f'{name}:timeline-missing-or-invalid')
        result = evaluate_case(name, events, directory)
        report['cases'][name] = result
        report['probeFailures'].extend(f'{name}:{issue}' for issue in result['probeFailures'])
        report['productRed'].extend(f'{name}:{issue}' for issue in result['productRed'])
    report['status'] = 'pass' if not report['probeFailures'] and not report['productRed'] else 'fail'
    return report


def synthetic_c_case():
    sid = 'synthetic-session-id'
    events = [
        {'event': 'case-finished'}, {'event': 'backend', 'provider': 'pi', 'model': 'fake/fake-1'},
        {'event': 'language-visible', 'language': 'en'}, {'event': 'seed-visible-reference'},
        {'event': 'create', 'source': 'android', 'sid': None},
        {'event': 'created', 'source': 'android', 'status': 201, 'sid': sid},
        {'event': 'hold', 'channel': 'create', 'sid': sid},
        {'event': 'client-waiting-create', 'sid': sid, 'persisted': True, 'listed': False},
        {'event': 'late-create-page', 'sid': sid, 'page': 'seed', 'seedDraftVisible': True},
        {'event': 'inventory', 'records': {sid: {'prompted': False}}, 'calls': []},
    ]
    events.extend({'event': 'frame', 'name': name, 'filename': name + '.png', 'sha256': '0' * 64,
                   'foreground': 'app', 'labels': {OTHER: True}} for name in FRAMES['C'])
    return events


def self_test():
    positive = evaluate_case('en-C', synthetic_c_case(), verify_files=False)
    if positive['status'] != 'pass':
        raise SystemExit('positive synthetic gate check failed: ' + json.dumps(positive))
    negative_events = [event for event in synthetic_c_case() if event.get('event') != 'created']
    negative = evaluate_case('en-C', negative_events, verify_files=False)
    if negative['status'] == 'pass':
        raise SystemExit('negative synthetic gate check unexpectedly passed')
    print('Host self-check passed: synthetic positive accepted; missing creation evidence rejected.')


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
        report = {'qaSha': qa_sha, 'selection': selection, 'status': 'fail',
                  'probeFailures': ['validator-error:' + type(failure).__name__], 'productRed': [], 'cases': {}}
    (out / 'verdict.json').write_text(json.dumps(report, indent=2, ensure_ascii=False) + '\n')
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if report['status'] == 'pass' else 1


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
