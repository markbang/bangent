"""Deterministic host regressions. Every device observation here is synthetic."""
from contextlib import closing, contextmanager, nullcontext
from copy import deepcopy
from hashlib import sha256
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import socket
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

from first_check import BASE, TREE, FIRST, OTHER, FINAL, FRAMES, MAIN, digest, evaluate_case, evaluate_selection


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


def fixture(directory, name):
    directory.mkdir()
    language, kind = name.split('-')
    sid, seed, rid, port = 'observed-created-id', 'observed-seed-id', 'observed-request-id', 43127
    title, target_title, origin = 'HarborSynthetic', 'Untitled', f'http://127.0.0.1:{port}'
    new_chat = '新对话' if language == 'zh' else 'New chat'
    composer = '给 Bangent 发消息…' if language == 'zh' else 'Message Bangent…'
    events = []

    def emit(event, **values):
        events.append(dict(event=event, **values))

    def request(xid, path, method='GET'):
        emit('request', xid=xid, path=path, method=method, source='android',
             host=f'127.0.0.1:{port}', origin=origin, localPort=port, peerHost='127.0.0.1')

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
    target = record(sid, target_title)
    state = dict(records={seed: seed_record, sid: target}, calls=[[1, 'fake-1', 'user', digest(title)]],
                 listed=[dict(id=seed, title=title)], nextCursor=None)

    def inventory(stage):
        emit('inventory', stage=stage, **write_json(directory, 'inventory-' + stage + '.json', state))

    emit('backend', provider='pi', model='fake/fake-1')
    emit('seed', sid=seed, title=title, rid='seed-request')
    emit('listener-started', port=port)
    emit('reverse', port=port, mappings=[['emulator-synthetic', f'tcp:{port}', f'tcp:{port}']])
    events.append(frame(directory, 'connect-address-entered', ('Your agent, your server',), origin))
    request('login-transport', '/api/auth/login', 'POST')
    events.append(frame(directory, 'language-and-seed', ('新对话' if language == 'zh' else 'New chat', title)))
    inventory('seed-visible')
    request('create-transport', '/api/sessions', 'POST')
    emit('create', source='android', xid='create-transport')
    emit('created', source='android', xid='create-transport', sid=sid, status=201)
    if kind in ('C', 'CB'):
        emit('hold', channel='create', sid=sid, xid='create-transport')
        inventory('create-held')
        if kind == 'C':
            events.append(frame(directory, 'C-competing-chat-ime-hidden', (title, composer), OTHER))
        else:
            emit('system-back', phase='create-pending', result='sessions', keyboardBefore=False, keyboardAfter=False)
        emit('resume', channel='create', sid=sid, xid='create-transport')
        emit('wire', channel='create', sid=sid, xid='create-transport')
        if kind == 'C':
            boundary_index = len(events) - 1
            events.append(frame(directory, 'C-after-late-create', (title, composer), OTHER))
            emit('late-create-page', sid=sid, seed=seed, xid='create-transport', page='seed', displayedSid=seed,
                 boundarySeq=boundary_index, frameSeq=len(events) - 1)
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
    else:
        request('prompt-transport', f'/api/sessions/{sid}/prompt', 'POST')
        emit('physical-send-tap')
        emit('prompt', source='android', sid=sid, rid=rid, xid='prompt-transport', text=digest(FIRST), plain=True)
        if kind == 'I':
            emit('hold', channel='request', sid=sid, rid=rid, xid='prompt-transport')
            inventory('I-request-held')
            emit('closed', channel='request', sid=sid, rid=rid, xid='prompt-transport', reason='client-eof')
        else:
            target['db']['prompted'] = 1
            target['api']['receipts'] = [rid]
            written(target, 'target')
            target['sessionEntries'].append(dict(type='custom', customType='bangent_prompt',
                                                 data=dict(requestId=rid, disposition='started')))
            emit('forward', sid=sid, rid=rid, xid='prompt-transport')
            emit('ack', sid=sid, rid=rid, xid='prompt-transport', status=200, disposition='started')
            request('sse-transport', f'/api/sessions/{sid}/events')
            emit('receipt', sid=sid, rid=rid, xid='sse-transport', started=True)
            if kind == 'H':
                for channel, xid in (('http', 'prompt-transport'), ('sse', 'sse-transport')):
                    emit('hold', channel=channel, sid=sid, rid=rid, xid=xid)
                inventory('H-confirmations-held')
                for channel, xid in (('http', 'prompt-transport'), ('sse', 'sse-transport')):
                    emit('closed', channel=channel, sid=sid, rid=rid, xid=xid, reason='client-eof')
            else:
                for channel, xid in (('http', 'prompt-transport'), ('sse', 'sse-transport')):
                    emit('wire', channel=channel, sid=sid, rid=rid, xid=xid)
            emit('model-computed', sid=sid, rid=rid, text=digest(FIRST), role='user', model='fake-1', replyId='fake-reply-2')
            state['calls'].append([2, 'fake-1', 'user', digest(FIRST)])
            messages = [['user', digest(FIRST), None, None, None],
                        ['assistant', digest('ack: ' + FIRST), 'fake', 'fake-1', 'stop']]
            target['api']['messages'] = messages
            target['sessionEntries'].extend(dict(type='message', message=message) for message in messages)
            emit('run-settled', sid=sid, rid=rid)
    for label in FRAMES[kind]:
        if any(row['event'] == 'frame' and row['name'] == label for row in events):
            continue
        texts, draft_text = (title,), OTHER
        if label in ('H-return-to-submitted-chat', 'S-in-place-reply', 'S-normal-reply'):
            texts, draft_text = (title, FIRST, 'ack: ' + FIRST), ''
        events.append(frame(directory, label, texts, draft_text))
    inventory(FINAL[kind])
    emit('case-finished', name=name)
    emit('reverse-removed', port=port, errors=[], mappings=[])
    emit('listener-stopped', port=port)
    return sequence(events)


def gate_test(output=None):
    temporary = tempfile.TemporaryDirectory(prefix='first-gate-test-') if output is None else nullcontext(str(output))
    if output is not None:
        Path(output).mkdir()
    with temporary as tmp:
        root = Path(tmp)
        fixtures = {}
        for language in ('en', 'zh'):
            for kind in ('C', 'CB', 'D', 'I', 'H', 'S'):
                name = language + '-' + kind
                events = fixture(root / name, name)
                fixtures[name] = events
                result = evaluate_case(name, events, root / name)
                require(result['status'] == 'pass', f'positive {name}: {result}')
                (root / name / 'timeline.jsonl').write_text(''.join(json.dumps(event) + '\n' for event in events))
        apk = '1' * 64
        (root / 'source.tsv').write_text(f'qa\tsynthetic-qa\ncandidate\t{BASE}\ncandidate-tree\t{TREE}\nverified-pristine\ttrue\ndebug-apk-sha256\t{apk}\n')
        (root / 'installed.json').write_text(json.dumps(dict(sdk=35, abi='x86_64', kvm=True, apkSha256=apk, deviceSha256=apk)))
        require(evaluate_selection(root, 'all', 'synthetic-qa')['status'] == 'pass', 'full synthetic selection')
        if output is not None:
            (root / 'synthetic-verdict.json').write_text(json.dumps(evaluate_selection(root, 'all', 'synthetic-qa'), indent=2) + '\n')
            (root / 'SYNTHETIC.txt').write_text('Host-generated fixtures only. PNGs are 1x1 synthetic pixels. All device/provenance values are fabricated test inputs.\n')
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

        def forged_pending(events):
            discard(events, 'inventory', stage='create-held')
            events.append(dict(event='client-waiting-create', sid='observed-created-id', persisted=True))
        negative('en-C', 'persisted=True without API/DB artifact', forged_pending, 'pending-create-api-db-not-observed')

        def forged_seed(events):
            item = next(row for row in events if row['event'] == 'frame' and row['name'] == 'language-and-seed')
            replacement = frame(root / 'en-C', 'forged-language', ('New chat',))
            item.update({key: value for key, value in replacement.items() if key != 'name'})
            events.append(dict(event='seed-visible-reference', sid='observed-seed-id', title='HarborSynthetic'))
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
        negative('en-C', 'UI address differs from mapped endpoint',
                 lambda rows: next(row for row in rows if row['event'] == 'frame' and row['name'] == 'connect-address-entered').update(
                     **{key: value for key, value in frame(root / 'en-C', 'wrong-address', (), 'http://127.0.0.1:9').items() if key != 'name'}),
                 'ui-server-address-mismatch')

        def change_frame(events, label, replacement):
            row = next(row for row in events if row['event'] == 'frame' and row['name'] == label)
            row.update({key: value for key, value in replacement.items() if key != 'name'})

        def contradictory_ui(events):
            change_frame(events, 'C-after-late-create', frame(root / 'en-C', 'wrong-product-page', ('New chat',)))
            observed = next(row for row in events if row['event'] == 'late-create-page')
            observed.update(page='sessions', displayedSid=None, seedDraftVisible=True)
        negative('en-C', 'actual list after late create even with literal draft-success flag', contradictory_ui,
                 'late-create-took-over-competing-chat', status='product-red')

        def created_page(events, add_snapshot=True):
            change_frame(events, 'C-after-late-create',
                         frame(root / 'en-C', 'late-created-page', ('Untitled', 'Message Bangent…')))
            observed = next(row for row in events if row['event'] == 'late-create-page')
            observed.update(page='created', displayedSid='observed-created-id')
            if add_snapshot:
                req = next(row for row in events if row['event'] == 'request')
                events[observed['frameSeq']:observed['frameSeq']] = [
                    dict(req, xid='late-snapshot', path='/api/sessions/observed-created-id', method='GET'),
                    dict(event='snapshot', sid='observed-created-id', xid='late-snapshot', status=200),
                    dict(event='wire', channel='snapshot', sid='observed-created-id', xid='late-snapshot')]
                observed['frameSeq'] += 3
        negative('en-C', 'late-created actual page with matching Android snapshot', created_page,
                 'late-create-took-over-competing-chat', status='product-red')
        negative('en-C', 'late-created title without Android snapshot', lambda rows: created_page(rows, False),
                 'late-create-page-identity-not-proven', no_red=True)
        negative('en-C', 'resume without response on wire or observed EOF',
                 lambda rows: discard(rows, 'wire', channel='create'), 'create-boundary-not-resolved', no_red=True)

        def rewrite_inventory(name, events, stage, suffix, edit):
            directory = root / name
            row = next(row for row in events if row['event'] == 'inventory' and row['stage'] == stage)
            payload = json.loads((directory / row['filename']).read_text())
            edit(payload)
            row.update(write_json(directory, 'modified-' + suffix + '.json', payload))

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
                         frame(root / 'en-D', 'D-listed-seed-only', ('New chat', 'All projects'), rows=('HarborSynthetic',)))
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
                self.wfile.write(b'data: {"type":"bangent_prompt_taken","requestId":"held-rid","started":true}\n\n')
                self.wfile.flush()
                self.server.cancelled.wait(5)
                return
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            self.rfile.read(int(self.headers.get('Content-Length', '0')))
            if self.path == '/v1/chat/completions':
                body = b'data: {"id":"fake-reply-7","choices":[{"delta":{"content":"ack"}}]}\n\ndata: [DONE]\n\n'
                self.send_response(200)
                self.send_header('Content-Type', 'text/event-stream')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            body = b'{"disposition":"started"}'
            self.send_response(200)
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
        for title in ('Harbor', 'Untitled'):
            trace = wire.Trace(root / title)
            device = wire.Device(trace.out, None, trace)
            raw = (f'<hierarchy><node package="{wire.APP}" text="{title}" content-desc=""/>'
                   f'<node package="{wire.APP}" text="" content-desc="Message Bangent…"/></hierarchy>').encode()
            trace('resume', channel='create', sid='new', xid='request')

            def after_capture():
                require(bool(trace.find('wire', channel='create')), 'captured before actual wire')
                return wire.Frame(raw)

            with (patch.object(device, 'see', side_effect=AssertionError('must not wait for a success page')),
                  patch.object(device, 'diagnostic_frame', side_effect=after_capture),
                  patch.object(device, 'foreground', return_value=MAIN),
                  patch.object(wire, 'sleep', side_effect=lambda *_: trace('wire', channel='create', sid='new', xid='request')
                               if not trace.find('wire') else None),
                  patch.object(wire, 'adb', side_effect=lambda *args, **kw: png() if kw.get('binary') else '')):
                _, item = device.late_create_page('new', 'request', 'seed', 'Harbor', 'Untitled')
            expected = ('seed', 'seed') if title == 'Harbor' else ('created', 'new')
            observed, = trace.find('late-create-page')
            require((observed['page'], observed['displayedSid']) == expected and
                    observed['boundarySeq'] < item['seq'] == observed['frameSeq'] and
                    (trace.out / item['xml']).read_bytes() == raw and (trace.out / item['filename']).read_bytes() == png(),
                    'actual late-create capture')
            print(f'PASS synthetic actual {title} page captured after wire, with both raw files and session identity')

        @contextmanager
        def backend(*_):
            class Control:
                port = 9
                def seed(self, trace):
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
                  patch.object(wire, 'launch'), patch.object(wire, 'adb', side_effect=lambda *a, **kw: png() if kw else ''),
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
            else:
                item = next(row for row in events if row['event'] == 'frame' and row['name'] == 'probe-failure')
                require((directory / item['filename']).read_bytes() == png(), 'lost failure png')
                if failure_mode == 'xml-unavailable':
                    require(item['captureErrors'] == ['xml-unavailable'] and not item.get('xml'), 'invented XML')
                else:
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
