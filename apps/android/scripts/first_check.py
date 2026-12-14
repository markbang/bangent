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
FINAL = {'C': 'C-created-no-prompt', 'CB': 'C-created-no-prompt', 'D': 'D-unsent-and-findable-reference',
         'I': 'I-client-request-not-forwarded', 'H': 'H-service-accepted-and-once', 'S': 'S-one-normal-run'}
MAIN = 'dev.bangent.app/dev.bangent.app.MainActivity'
APP = 'dev.bangent.app'
COMPOSER = ('Message Bangent…', '给 Bangent 发消息…')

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
        if label in frame_events and label not in ('C-system-back-pending', 'C-after-late-create'):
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
        restored('C-seed-draft-restored')
        if kind == 'CB':
            back = one('system-back', phase='create-pending')
            need(back.get('result') in ('sessions', 'other-app-page', 'left-app')
                 and back.get('keyboardBefore') is False and back.get('keyboardAfter') is False
                 and held.get('seq', 0) < back.get('seq', 0) < boundary.get('seq', 0),
                 'true-system-back-not-observed')
        else:
            before = frame_events.get('C-competing-chat-ime-hidden', {})
            after = frame_events.get('C-after-late-create', {})
            after_root = roots.get('C-after-late-create')
            ordered = bool(before and after and boundary) and before['seq'] < boundary['seq'] < after['seq']
            need(ordered, 'late-create-ui-order-not-proven')
            need(labeled('C-competing-chat-ime-hidden', title) and draft('C-competing-chat-ime-hidden', OTHER)
                 and before.get('keyboard') is False, 'competing-chat-before-return-unproven')
            observed = one('late-create-page', sid=sid, xid=create_xid, seed=seed_id)
            page = page_identity(after_root, after.get('activity'), title, pending_record.get('api', {}).get('title'))
            linked = (ordered and bool(pending_record) and page not in ('unknown', 'unknown-chat')
                      and observed.get('boundarySeq') == boundary.get('seq') and observed.get('frameSeq') == after.get('seq')
                      and observed.get('seq', 0) > after['seq'] and observed.get('page') == page
                      and observed.get('displayedSid') == {'seed': seed_id, 'created': sid}.get(page))
            if linked and page == 'created':
                linked = android_snapshot(sid, boundary['seq'], after['seq'])
            need(linked, 'late-create-page-identity-not-proven')
            if linked:
                product(page == 'seed', 'late-create-took-over-competing-chat')
                if page == 'seed':
                    restored('C-after-late-create')
        final_seed = record(final, seed_id, 'seed-draft-after-create-not-observed')
        saved = one('draft-persisted', sid=seed_id, draft=digest(OTHER))
        need(saved and saved.get('seq', 0) < final_event.get('seq', 0), 'seed-draft-save-not-observed')
        if final_seed:
            product(final_seed['api']['draftHash'] == digest(OTHER), 'seed-draft-not-persisted')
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
            if kind == 'H':
                held_state = state('H-confirmations-held')
                held_record = record(held_state, sid, 'held-confirmations-api-db-missing')
                need(rid in held_record.get('api', {}).get('receipts', []), 'held-confirmations-api-receipt-missing')
                need(any(row.get('customType') == 'bangent_prompt' and row['data'] ==
                         {'requestId': rid, 'disposition': 'started'} for row in held_record.get('sessionEntries', [])),
                     'held-confirmations-pi-receipt-missing')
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
