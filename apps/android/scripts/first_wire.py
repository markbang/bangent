"""R23: R16's isolated Pi backend and loopback transport, without application hooks."""
from contextlib import contextmanager, ExitStack
from hashlib import sha256
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
from select import select
import socket
import sqlite3
import subprocess
import tempfile
from threading import Event, RLock, Thread
from time import monotonic, sleep
from uuid import uuid4
import runpy

ROOT = Path(__file__).resolve().parent
reading = runpy.run_path(str(ROOT / 'reading-qa.py'))
ReadingQa, adb, until, require, Frame, APP, MAIN = (reading[k] for k in ('ReadingQa', 'adb', 'until', 'require', 'Frame', 'APP', 'MAIN_ACTIVITY'))
FIRST, OTHER = 'FirstLetter23', 'NextDraft23'
LOGIN = dict(email='reading-fixture@example.test', password='round-nine-fixture-only')
HOP = {'connection', 'transfer-encoding', 'content-length', 'keep-alive', 'accept-encoding'}
SESSIONS = '/api/sessions'


def check(ok, label):
    if not ok:
        raise RuntimeError(label)


def wait(label, read, seconds=12):
    deadline = monotonic() + seconds
    while monotonic() < deadline:
        if value := read():
            return value
        sleep(.1)
    raise RuntimeError(label)


def digest(value):
    return sha256(value.encode()).hexdigest()


class Trace:
    def __init__(self, out):
        out.mkdir()
        self.out = out
        self.events = []
        self.lock = RLock()
        self.start = monotonic()

    def __call__(self, event, **data):
        with self.lock:
            row = dict(ms=round((monotonic() - self.start) * 1000), event=event, **data)
            with (self.out / 'timeline.jsonl').open('a') as log:
                print(json.dumps(row), file=log)
            self.events.append(row)
            return row

    def find(self, event, **data):
        return [r for r in self.events if r['event'] == event and data.items() <= r.items()]

    def need(self, event, **data):
        return wait(event, lambda: self.find(event, **data))[-1]


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class Api:
    def __init__(self, port):
        self.port = port
        self.jar = SimpleCookie()
        self.origin = f'http://127.0.0.1:{port}'

    def open(self, path, data=None, accept='application/json'):
        conn = HTTPConnection('127.0.0.1', self.port, timeout=35)
        headers = {'Origin': self.origin, 'User-Agent': 'FirstHostControl', 'Accept': accept}
        if self.jar:
            headers.update(Cookie='; '.join(f'{k}={v.value}' for k, v in self.jar.items()),
                           **{'x-csrf-token': self.jar['bangent_csrf'].value})
        if data is not None:
            headers['Content-Type'] = 'application/json'
        conn.request('GET' if data is None else 'POST', path, None if data is None else json.dumps(data), headers)
        return conn

    def read(self, path, data=None, status=200):
        with self.open(path, data) as conn:
            response = conn.getresponse()
            check(response.status == status, f'api-{response.status}')
            for name, value in response.getheaders():
                if name.lower() == 'set-cookie':
                    self.jar.load(value)
            return json.loads(response.read())

    def view(self, sid):
        state = self.read(f'{SESSIONS}/{sid}')
        check(state['session']['id'] == sid, 'snapshot-id')
        return state

    def seed(self, trace):
        sid = self.read(SESSIONS, {'project': 'app'}, 201)['session']['id']
        title, rid = 'Harbor' + uuid4().hex[:6], str(uuid4())
        self.read(f'{SESSIONS}/{sid}/prompt', dict(requestId=rid, text=title))
        wait('seed-receipt', lambda: settled(self.view(sid), rid))
        trace('seed', sid=sid, title=title, rid=rid)
        return sid, title


def settled(snapshot, rid):
    view = snapshot['view']
    return not view['running'] and rid in view['promptReceipts'] and len(view['messages']) >= 2


# The fixture's built-in observer sees actual provider requests. Never serialize the system prompt or tools.
MODEL = '''
import { FakeProvider } from './packages/agent/src/fake/fake-openai.ts';
import { appendFileSync } from 'node:fs';
const model = new FakeProvider();
model.attach({add(kind, data) {
  if (kind !== 'provider') return;
  const last = data.messages.at(-1);
  const hash = new Bun.CryptoHasher('sha256').update(last.text).digest('hex');
  appendFileSync(process.env.MODEL_PROOF, JSON.stringify([data.reply, data.model, last.role, hash])+'\\n');
}});
console.log(model.start());
'''


@contextmanager
def backend(checkout, trace):
    with tempfile.TemporaryDirectory(prefix='first-pi-') as tmp, ExitStack() as stack:
        root = Path(tmp)
        for name in ('pi', 'home', 'workspace/app', 'attachments'):
            (root / name).mkdir(parents=True)
        api, agent = Api(free_port()), free_port()
        check(api.port != agent, 'loopback-port-collision')
        env = dict(PATH=os.environ['PATH'], HOME=str(root / 'home'), MODEL_PROOF=str(root / 'calls'),
                   BANGENT_PROVIDER='pi', BANGENT_API_PORT=str(api.port), PORT=str(api.port), BANGENT_AGENT_PORT=str(agent),
                   BANGENT_AGENT_TOKEN=uuid4().hex, BANGENT_AGENT_URL=f'http://127.0.0.1:{agent}',
                   BANGENT_BASE_URL=api.origin, BANGENT_DB=str(root / 'db'), PI_CODING_AGENT_DIR=str(root / 'pi'),
                   BANGENT_ATTACHMENTS_ROOT=str(root / 'attachments'), BANGENT_WORKSPACE_ROOT=str(root / 'workspace'))

        def stop(proc):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            if proc.stdout is not None:
                proc.stdout.close()

        def start(*args, stdout=subprocess.DEVNULL):
            proc = stack.enter_context(subprocess.Popen(['bun', '--no-env-file', *args], cwd=checkout, env=env,
                                                        stdout=stdout, stderr=subprocess.DEVNULL, text=True))
            stack.callback(stop, proc)
            return proc

        fixture = start('-e', MODEL, stdout=subprocess.PIPE)
        check(select([fixture.stdout], [], [], 6)[0], 'model-start')
        url = fixture.stdout.readline().strip()
        check(re.fullmatch(r'http://127\.0\.0\.1:\d+/v1', url), 'model-loopback')
        upstream_port = int(url.rsplit(':', 1)[1].removesuffix('/v1'))
        model_gate = stack.enter_context(ModelGate(upstream_port, trace))
        (root / 'pi/models.json').write_text(json.dumps({'providers': {'fake': {
            'baseUrl': model_gate.origin, 'api': 'openai-completions', 'apiKey': 'local-fake-not-a-secret',
            'models': [{'id': 'fake-1', 'input': ['text', 'image'], 'contextWindow': 128000, 'maxTokens': 4096}],
        }}}))
        (root / 'pi/settings.json').write_text(json.dumps({'defaultProvider': 'fake', 'defaultModel': 'fake-1'}))
        agent_log = (root / 'agent.log').open('w')
        stack.callback(agent_log.close)
        agent_proc = start('packages/agent/src/serve.ts', stdout=agent_log)
        server = start('packages/server/src/serve.ts')

        def ready():
            check(agent_proc.poll() is None and server.poll() is None, 'candidate-start')
            try:
                healthy = api.read('/api/health').get('ok')
                return healthy and 'bangent provider: pi (fake/fake-1) (requested=pi, effective=pi)' in agent_log.read_text()
            except OSError:
                return False
        wait('health-and-fake-pi', ready, seconds=20)
        api.read('/api/auth/setup', LOGIN, 201)
        trace('backend', provider='pi', model='fake/fake-1')
        yield api, root, model_gate


def conversation(messages):
    def message(m):
        content = m.get('content', '')
        text = content if isinstance(content, str) else ''.join(p.get('text', '') for p in content)
        return [m['role'], digest(text), m.get('provider'), m.get('model'), m.get('stopReason')]
    return [message(m) for m in messages]


def inventory(root, api, trace, stage):
    page = api.read(SESSIONS + '?limit=100')
    records = {}
    with sqlite3.connect((root / 'db').as_uri() + '?mode=ro', uri=True) as db:
        rows = db.execute('SELECT session_id, draft, prompted, deleted_at, pi_session_file FROM sessions').fetchall()
    for sid, draft, prompted, deleted, filename in rows:
        record = dict(draft=digest(draft), prompted=bool(prompted), deleted=deleted is not None)
        records[sid] = record
        if filename and Path(filename).is_file():
            file = Path(filename).resolve()
            check(file.is_relative_to(root.resolve() / 'pi'), 'session-file-location')
            raw = file.read_bytes()
            entries = [json.loads(x) for x in raw.splitlines() if x]
            record.update(piFileSha256=sha256(raw).hexdigest(), piId=entries[0]['id'],
                          receipts=[[e['data']['requestId'], e['data']['disposition']] for e in entries
                                    if e.get('customType') == 'bangent_prompt'],
                          turns=conversation([e['message'] for e in entries if e['type'] == 'message']))
        if not deleted:
            snapshot = api.view(sid)
            view = snapshot['view']
            record.update(running=view['running'], viewReceipts=view['promptReceipts'],
                          viewMessages=conversation(view['messages']), viewDraft=digest(snapshot.get('draft', '')))
    calls = [json.loads(line) for line in (root / 'calls').read_text().splitlines()]
    return trace('inventory', stage=stage, records=records, calls=calls, listed=[s['id'] for s in page['sessions']])


class Relay(ThreadingHTTPServer):
    def __init__(self, port, trace, kind):
        super().__init__(('127.0.0.1', 0), Handler)
        self.upstream, self.trace, self.kind = port, trace, kind
        self.origin = f'http://127.0.0.1:{self.server_port}'
        self.target = None
        self.submitted = Event()
        self.released = Event()
        self.cancelled = Event()
        self.model_gate = None

    def __enter__(self):
        Thread(target=self.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *_):
        self.cancelled.set()
        self.shutdown()
        self.server_close()

    def release(self):
        self.trace('release')
        self.released.set()

    def handle_error(self, *_):
        self.trace('relay-error')


def frames(stream):
    lines = []
    for line in iter(stream.readline, b''):
        lines.append(line)
        if not line.strip():
            data = b'\n'.join(x[5:].strip() for x in lines if x.startswith(b'data:'))
            yield b''.join(lines), json.loads(data) if data else {}
            lines = []


class ModelGate(ThreadingHTTPServer):
    def __init__(self, upstream, trace):
        super().__init__(('127.0.0.1', 0), ModelHandler)
        self.upstream, self.trace = upstream, trace
        self.target = None
        self.released = Event()
        self.origin = f'http://127.0.0.1:{self.server_port}/v1'

    def __enter__(self):
        Thread(target=self.serve_forever, daemon=True).start()
        return self

    def __exit__(self, *_):
        self.released.set()
        self.shutdown()
        self.server_close()

    def release(self):
        self.trace('model-release')
        self.released.set()


class ModelHandler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        gate = self.server
        check(self.path == '/v1/chat/completions', 'model-route')
        body = self.rfile.read(int(self.headers.get('Content-Length', '0')))
        request = json.loads(body)
        last = request['messages'][-1]
        content = last.get('content', '')
        text = content if isinstance(content, str) else ''.join(p.get('text', '') for p in content)
        target = last.get('role') == 'user' and gate.target == digest(text)
        with HTTPConnection('127.0.0.1', gate.upstream, timeout=40) as conn:
            conn.request('POST', self.path, body, {'Content-Type': 'application/json'})
            response = conn.getresponse()
            self.send_response(response.status)
            self.send_header('Content-Type', response.getheader('Content-Type', 'application/json'))
            self.send_header('Connection', 'close')
            self.end_headers()
            first = True
            for packet, event in frames(response):
                if target and first:
                    first = False
                    check(response.status == 200 and event.get('choices'), 'fake-provider-no-first-token')
                    gate.trace('model-computed', text=gate.target, role=last['role'], model=request['model'])
                    check(gate.released.wait(45), 'model-gate-expired')
                self.wfile.write(packet)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *_):
        pass

    def respond(self, response, body=None):
        self.send_response_only(response.status)
        self.send_header('Connection', 'close')
        self.close_connection = True
        for k, v in response.getheaders():
            if k.lower() not in HOP:
                self.send_header(k, v)
        if body is not None:
            self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def hold(self, channel, **data):
        r = self.server
        r.trace('hold', channel=channel, **data)
        deadline = monotonic() + 45
        while not r.cancelled.is_set():
            check(monotonic() < deadline, 'gate-expired')
            # Neither send a pending request nor replay a response on behalf of a disconnected client.
            try:
                if select([self.connection], [], [], .04)[0]:
                    check(not self.connection.recv(1, socket.MSG_PEEK), 'unexpected-pipeline')
                    break
            except OSError:
                break
            if r.released.is_set():
                r.trace('resume', channel=channel, **data)
                return True
        r.trace('closed' if not r.cancelled.is_set() else 'teardown', channel=channel, **data)
        self.close_connection = True
        return False

    def stream(self, response, sid, endpoint):
        r = self.server
        self.respond(response)
        r.trace('stream', sid=sid, status=response.status)
        pending = bytearray()
        for packet, event in frames(response):
            kind = event.get('type')
            if sid is None and kind in ('upsert', 'remove', 'ready', 'snapshot'):
                r.trace('rail', kind=kind, sid=event.get('session', {}).get('id', event.get('id')))
            receipt = endpoint == 'events' and kind == 'bangent_prompt_taken'
            fields = dict(sid=sid, rid=event.get('requestId'))
            if receipt:
                r.trace('receipt', **fields, started=event.get('started', False))
            if (r.kind == 'H' and sid == r.target and r.submitted.is_set() and not r.released.is_set()):
                pending.extend(packet)
                if not receipt:
                    continue
                if not self.hold('sse', **fields):
                    return
                packet = b''
            if pending:
                self.wfile.write(pending)
                pending.clear()
            if packet:
                self.wfile.write(packet)
            if receipt:
                r.trace('wire', channel='sse', **fields)

    def relay(self):
        r = self.server
        path = self.path.split('?')[0]
        match = re.fullmatch(r'/api/sessions/([^/]+)(?:/(.+))?', path)
        sid, endpoint = match.groups() if match else (None, None)
        client = self.headers.get('user-agent', '')
        source = 'android' if client.startswith('Bangent-Android/') else 'host' if client == 'FirstHostControl' else 'unknown'
        create = self.command == 'POST' and path == SESSIONS
        prompt = self.command == 'POST' and endpoint == 'prompt'
        draft = self.command == 'PUT' and endpoint == 'draft'
        snap = self.command == 'GET' and sid and endpoint is None
        size = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(size)
        check(len(body) == size and not self.headers.get('Transfer-Encoding'), 'body-framing')
        fields = dict(sid=sid)
        if create:
            r.trace('create', source=source)
        elif prompt:
            obj = json.loads(body)
            fields.update(rid=obj['requestId'])
            r.submitted.set()
            r.trace('prompt', source=source, **fields, text=digest(obj['text']), body=sha256(body).hexdigest(),
                    plain=not obj.get('attachments') and not obj.get('behavior'))
            if r.kind == 'H' and r.model_gate is not None:
                r.model_gate.target = digest(obj['text'])
            if r.kind == 'I' and not r.released.is_set() and not self.hold('request', **fields):
                return
            r.trace('forward', **fields)
        elif draft:
            fields.update(draft=digest(json.loads(body)['draft']))
            r.trace('draft', source=source, **fields)
        elif self.command != 'GET' and path.startswith(SESSIONS):
            r.trace('other-write', sid=sid)
        with HTTPConnection('127.0.0.1', r.upstream, timeout=45) as upstream:
            upstream.request(self.command, self.path, body or None,
                             {k: v for k, v in self.headers.items() if k.lower() not in HOP})
            response = upstream.getresponse()
            if response.getheader('Content-Type', '').startswith('text/event-stream'):
                self.stream(response, sid, endpoint)
                return
            answer = response.read()
            channel = None
            if create and response.status == 201:
                r.target = fields['sid'] = json.loads(answer)['session']['id']
                fields['source'] = source
                r.trace('created', **fields, status=response.status)
                channel = 'create'
                if r.kind in ('C', 'CB') and not self.hold(channel, **fields):
                    return
            elif prompt:
                result = json.loads(answer) if response.status == 200 else {}
                r.trace('ack', **fields, status=response.status, disposition=result.get('disposition'))
                channel = 'http'
                if r.kind == 'H' and not r.released.is_set() and not self.hold(channel, **fields):
                    return
            elif draft:
                r.trace('draft-ack', **fields, status=response.status)
            elif snap:
                result = json.loads(answer) if response.status == 200 else {}
                fields.update(receipts=result.get('view', {}).get('promptReceipts', []), draft=digest(result.get('draft', '')))
                r.trace('snapshot', **fields, status=response.status)
                channel = 'snapshot'
                if r.kind == 'H' and sid == r.target and r.submitted.is_set() and not r.released.is_set():
                    if not self.hold(channel, **fields):
                        return
            elif path == SESSIONS and response.status == 200:
                r.trace('list', ids=[s['id'] for s in json.loads(answer)['sessions']])
            self.respond(response, answer)
            if channel:
                r.trace('wire', channel=channel, **fields)

    def run_relay(self):
        try:
            self.relay()
        except (BrokenPipeError, ConnectionResetError):
            self.server.trace('socket-disconnect')
            self.close_connection = True

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = run_relay


class Device(ReadingQa):
    def __init__(self, out, origin, trace):
        super().__init__(out)
        self.origin, self.trace = origin, trace
        self.index = 0

    def snap(self, name):
        frame = self.diagnostic_frame()
        focus = self.foreground()
        check(frame is not None and focus == MAIN, f'ui-unavailable:{name}')
        pixels = adb('exec-out', 'screencap', '-p', binary=True)
        check(pixels.startswith(b'\x89PNG\r\n\x1a\n'), f'png:{name}')
        filename = f'frame-{self.index:02d}-{name}.png'
        self.index += 1
        (self.out / filename).write_bytes(pixels)
        ime = adb('shell', 'dumpsys', 'input_method')
        shown = bool(re.search(r'mInputShown=true|mShowRequested=true', ime))
        self.trace('frame', name=name, filename=filename, sha256=sha256(pixels).hexdigest(),
                   foreground='app' if focus == MAIN else 'other', keyboard=shown,
                   labels={k: bool(frame.labeled(k)) for k in ('New chat', '新对话', 'Chats', '对话', 'Settings', '设置', 'Send', '发送', 'Back', '返回', FIRST, OTHER)})
        return frame

    def see(self, predicate, label):
        return until(label, lambda: (f := self.diagnostic_frame()) if f is not None and self.foreground() == MAIN and predicate(f) else None)

    def click(self, label, fallback=None):
        choices = (label,) if fallback is None else (label, fallback)
        frame = self.see(lambda f: any(f.labeled(x) for x in choices), 'click:' + '|'.join(choices))
        node = next(f.labeled(x) for x in choices if f.labeled(x))
        check(node.get('enabled') != 'false', f'disabled:{label}')
        self.tap(node)

    def typed(self, text):
        return self.see(lambda f: any(n.get('text') == text for n in f.fields()), 'typed:' + digest(text))

    def enter(self, value):
        frame = self.see(lambda f: f.labeled('Message Bangent…') or f.labeled('给 Bangent 发消息…'), 'composer')
        field = next((n for n in frame.fields() if n.get('text')), None)
        if field:
            self.tap(field)
            for _ in field['text']:
                adb('shell', 'input', 'keyevent', 'KEYCODE_DEL')
        else:
            self.tap(frame.labeled('Message Bangent…') or frame.labeled('给 Bangent 发消息…'))
        self.type_text(value)
        return self.typed(value)

    def send(self):
        frame = self.see(lambda f: f.labeled('Send') or f.labeled('发送'), 'send')
        node = frame.labeled('Send') or frame.labeled('发送')
        check(node.get('enabled') == 'true', 'send-disabled')
        self.tap(node)
        self.trace('physical-send-tap')

    def chat(self, title):
        return self.see(lambda f: f.labeled(title) and (f.labeled('Message Bangent…') or f.labeled('给 Bangent 发消息…')),
                        'chat:' + digest(title))

    def open_seed(self, title):
        frame = self.see(lambda f: f.labeled('New chat') or f.labeled('新对话'), 'sessions')
        node = frame.labeled(title) or next((n for n in frame.nodes if n.get('text', '').startswith((title + ',', title + '\n'))), None)
        check(node is not None, 'seed-not-visible')
        self.tap(node)
        return self.chat(title)

    def prepare_language(self, language):
        self.click('Settings', '设置')
        label = '简体中文' if language == 'zh' else 'English'
        frame = self.see(lambda f: f.labeled(label) is not None, 'language-options')
        self.tap(frame.labeled(label))
        sessions_label = '对话' if language == 'zh' else 'Chats'
        self.click(sessions_label, 'Chats' if language == 'zh' else '对话')
        return self.see(lambda f: f.labeled('新对话' if language == 'zh' else 'New chat') is not None, 'native-language:' + language)

    def back_icon(self):
        self.click('Back', '返回')

    def observe_system_back(self, name):
        ime_before = adb('shell', 'dumpsys', 'input_method')
        keyboard_before = bool(re.search(r'mInputShown=true|mShowRequested=true', ime_before))
        adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
        focus = self.foreground()
        frame = self.diagnostic_frame() if focus == MAIN else None
        ime_after = adb('shell', 'dumpsys', 'input_method')
        keyboard_after = bool(re.search(r'mInputShown=true|mShowRequested=true', ime_after))
        pixels = adb('exec-out', 'screencap', '-p', binary=True)
        check(pixels.startswith(b'\x89PNG\r\n\x1a\n'), f'png:{name}')
        filename = f'frame-{self.index:02d}-{name}.png'
        self.index += 1
        (self.out / filename).write_bytes(pixels)
        if keyboard_before and not keyboard_after and focus == MAIN:
            result = 'keyboard-dismissed'
        elif focus is None or (focus == MAIN and frame is None):
            result = 'unknown'
        elif focus.startswith(APP + '/') and frame and (frame.labeled('New chat') or frame.labeled('新对话')):
            result = 'sessions'
        elif focus.startswith(APP + '/'):
            result = 'other-app-page'
        else:
            result = 'left-app'
        self.trace('system-back', phase='create-pending', result=result, activity=focus,
                   keyboardBefore=keyboard_before, keyboardAfter=keyboard_after)
        self.trace('frame', name=name, filename=filename, sha256=sha256(pixels).hexdigest(),
                   foreground='app' if focus and focus.startswith(APP + '/') else 'other', keyboard=keyboard_after,
                   labels={k: bool(frame and frame.labeled(k)) for k in ('New chat', '新对话', 'Chats', '对话', FIRST, OTHER)})

    def wait_draft(self, api, sid, text):
        marker = digest(text)
        wait('draft-persisted', lambda: self.trace.find('draft-ack', sid=sid, draft=marker)
             and api.view(sid).get('draft') == text)
        self.trace('draft-persisted', sid=sid, draft=marker)

    def keyboard_back(self, text):
        adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
        frame = self.see(lambda f: any(n.get('text') == text for n in f.fields()), 'IME-dismiss-with-draft')
        check(self.foreground() == MAIN, 'ime-dismiss-left-app')
        keyboard_after = bool(re.search(r'mInputShown=true|mShowRequested=true', adb('shell', 'dumpsys', 'input_method')))
        self.trace('system-back', phase='ime-dismissal', result='keyboard-dismissed' if not keyboard_after else 'keyboard-still-open',
                   foreground='app' if self.foreground() == MAIN else 'other', keyboardAfter=keyboard_after,
                   draft=digest(text), page='chat')
        check(not keyboard_after, 'IME-back-did-not-hide-keyboard')
        self.snap('keyboard-dismissed')
        return frame


def install(checkout, out):
    serial = adb('get-serialno')
    check(re.fullmatch(r'emulator-\d+', serial) is not None and Path('/dev/kvm').is_char_device()
          and adb('shell', 'getprop', 'ro.build.version.sdk') == '35'
          and adb('shell', 'getprop', 'ro.product.cpu.abi') == 'x86_64', 'device-not-api35-kvm-x86')
    apk = checkout / 'apps/android/app/build/outputs/apk/debug/app-debug.apk'
    expected = sha256(apk.read_bytes()).hexdigest()
    check(f'debug-apk-sha256\t{expected}' in (out / 'source.tsv').read_text(), 'apk-hash-source')
    adb('install', str(apk), timeout=90)
    package_path = re.fullmatch(r'package:(/data/app/[A-Za-z0-9_/~.=+\-]+/base\.apk)', adb('shell', 'pm', 'path', APP))
    check(package_path is not None, 'installed-apk-path')
    actual = adb('shell', 'toybox', 'sha256sum', package_path[1]).split()[0]
    check(actual == expected, 'installed-apk-bytes')
    adb('shell', 'pm', 'clear', APP)
    data = {'serial': serial, 'sdk': 35, 'abi': 'x86_64', 'kvm': True, 'package': APP,
            'apkSha256': expected, 'deviceSha256': actual}
    (out / 'installed.json').write_text(json.dumps(data, indent=2) + '\n')
    return data


def launch(device):
    device.launch()
    device.login()
    device.see(lambda f: f.labeled('Chats') or f.labeled('对话'), 'signed-in-sessions')


def release_model(root, trace, api, sid, rid, gate):
    expected = digest(FIRST)
    trace.need('model-computed', text=expected)
    calls = root / 'calls'
    wait('provider-execution', lambda: calls.is_file() and any(
        call[3] == expected for call in (json.loads(line) for line in calls.read_text().splitlines())))
    provider = [json.loads(line) for line in calls.read_text().splitlines() if json.loads(line)[3] == expected]
    trace('provider', sid=sid, rid=rid, reply=provider[0][0], model=provider[0][1], role=provider[0][2], text=expected)
    gate.release()
    wait('agent-completed-run', lambda: (snap := api.view(sid))['view']['running'] is False
         and len(snap['view']['messages']) >= 2 and snap['view']['messages'][-1]['role'] == 'assistant')
    trace('run-settled', sid=sid, rid=rid)


def row_title(api, sid):
    return api.view(sid)['session']['title']


def case(name, checkout, evidence):
    lang, kind = name.split('-')
    out = evidence / name
    trace = Trace(out)
    with backend(checkout, trace) as (api, root, model_gate):
        sid_seed, seed_title = api.seed(trace)
        trace('seed-visible-reference', sid=sid_seed, title=seed_title)
        with Relay(api.port, trace, kind) as relay:
            relay.model_gate = model_gate
            device = Device(out, relay.origin, trace)
        endpoint = f'tcp:{relay.server_port}'
        adb('reverse', '--no-rebind', endpoint, endpoint)
        try:
            adb('shell', 'pm', 'clear', APP)
            launch(device)
            device.prepare_language(lang)
            trace('language-visible', language=lang, chats='对话' if lang == 'zh' else 'Chats',
                  newChat='新对话' if lang == 'zh' else 'New chat')

            if kind in ('C', 'CB'):
                device.click('New chat', '新对话')
                trace.need('hold', channel='create')
                sid = relay.target
                check(sid and api.view(sid)['session']['id'] == sid, 'created-session-visible-to-owner')
                listed = sid in [session['id'] for session in api.read(SESSIONS + '?limit=100')['sessions']]
                trace('client-waiting-create', sid=sid, persisted=True, listed=listed)
                if kind == 'CB':
                    device.observe_system_back('C-system-back-pending')
                    relay.release()
                    wait('create-response-released', lambda: relay.trace.find('resume', channel='create', sid=sid))
                    if device.foreground() != MAIN:
                        device.launch()
                    page = device.see(lambda f: f.labeled('New chat') or f.labeled('新对话'), 'post-system-back-list')
                    check(page.labeled('New chat') is not None or page.labeled('新对话') is not None, 'post-back-list')
                    device.open_seed(seed_title)
                    device.enter(OTHER)
                    device.wait_draft(api, sid_seed, OTHER)
                    device.snap('C-after-reopen-seed-draft')
                    device.keyboard_back(OTHER)
                    device.back_icon()
                    device.open_seed(seed_title)
                    device.snap('C-seed-draft-restored')
                else:
                    device.open_seed(seed_title)
                    device.enter(OTHER)
                    device.wait_draft(api, sid_seed, OTHER)
                    device.snap('C-competing-chat-before-create-return')
                    device.keyboard_back(OTHER)
                    device.snap('C-competing-chat-ime-hidden')
                    relay.release()
                    wait('create-response-released', lambda: relay.trace.find('resume', channel='create', sid=sid))
                    frame = device.see(lambda f: f.labeled(seed_title) or f.labeled('New chat') or f.labeled('新对话'), 'C-post-late-create')
                    is_seed = frame.labeled(seed_title) is not None and (frame.labeled('Message Bangent…') or frame.labeled('给 Bangent 发消息…')) is not None
                    trace('late-create-page', sid=sid, page='seed' if is_seed else 'new-chat', seedDraftVisible=any(n.get('text') == OTHER for n in frame.fields()))
                    device.snap('C-after-late-create')
                    if not is_seed:
                        device.back_icon()
                    device.open_seed(seed_title)
                    check(any(n.get('text') == OTHER for n in device.chat(seed_title).fields()), 'C-seed-new-draft-restored')
                    device.snap('C-seed-draft-restored')
                inventory(root, api, trace, 'C-created-no-prompt')

            elif kind == 'D':
                device.click('New chat', '新对话')
                page = device.see(lambda f: f.labeled('Message Bangent…') or f.labeled('给 Bangent 发消息…'), 'new-chat')
                sid = trace.need('created', source='android')['sid']
                check(page is not None, 'D-new-chat')
                device.enter(FIRST)
                device.wait_draft(api, sid, FIRST)
                device.snap('D-unsent-first-letter')
                device.keyboard_back(FIRST)
                device.back_icon()
                trace('returned-to-list', target=sid)
                listing = device.see(lambda f: f.labeled('New chat') or f.labeled('新对话'), 'D-list')
                device.snap('D-list-after-return')
                listing_ids = api.read(SESSIONS + '?limit=100')['sessions']
                listed = sid in [s['id'] for s in listing_ids]
                trace('draft-not-user-locatable', sid=sid, listed=listed, stored=api.view(sid)['draft'] == FIRST)
                device.open_seed(seed_title)
                device.enter(OTHER)
                device.wait_draft(api, sid_seed, OTHER)
                device.snap('D-existing-chat-new-draft')
                device.keyboard_back(OTHER)
                device.back_icon()
                device.open_seed(seed_title)
                check(any(n.get('text') == OTHER for n in device.chat(seed_title).fields()), 'D-existing-draft-not-visible-after-reopen')
                device.snap('D-existing-draft-after-reopen')
                inventory(root, api, trace, 'D-unsent-and-findable-reference')

            elif kind == 'I':
                device.click('New chat', '新对话')
                device.chat('New chat' if lang == 'en' else '新对话')
                sid = trace.need('created', source='android')['sid']
                device.enter(FIRST)
                device.snap('I-before-send')
                device.send()
                event = trace.need('prompt', source='android', sid=sid)
                check(event['plain'], 'I-not-plain-ordinary-text')
                trace('client-request-withheld', sid=sid, rid=event['rid'], receivedByServer=False)
                device.snap('I-request-withheld-before-leave')
                device.back_icon()
                device.open_seed(seed_title)
                device.enter(OTHER)
                device.wait_draft(api, sid_seed, OTHER)
                device.snap('I-next-chat-draft')
                device.keyboard_back(OTHER)
                device.back_icon()
                device.open_seed(seed_title)
                device.see(lambda f: any(n.get('text') == OTHER for n in f.fields()), 'I-seed-draft-restored')
                device.snap('I-seed-new-draft-restored')
                trace.need('closed', channel='request', sid=sid, rid=event['rid'])
                inventory(root, api, trace, 'I-client-request-not-forwarded')

            elif kind in ('H', 'S'):
                device.click('New chat', '新对话')
                device.chat('New chat' if lang == 'en' else '新对话')
                sid = trace.need('created', source='android')['sid']
                device.enter(FIRST)
                device.snap(kind + '-before-send')
                device.send()
                prompt = trace.need('prompt', source='android', sid=sid)
                check(prompt['plain'], kind + '-not-plain-ordinary-text')
                if kind == 'H':
                    trace.need('hold', channel='http', sid=sid, rid=prompt['rid'])
                    trace.need('receipt', sid=sid, rid=prompt['rid'], started=True)
                    trace.need('hold', channel='sse', sid=sid, rid=prompt['rid'])
                    trace('service-received-ui-unconfirmed', sid=sid, rid=prompt['rid'],
                          httpStatus=trace.need('ack', sid=sid, rid=prompt['rid'])['status'],
                          piReceiptIntercepted=True, httpWire=False, sseWire=False)
                    device.snap('H-both-confirmations-withheld')
                else:
                    trace.need('wire', channel='http', sid=sid, rid=prompt['rid'])
                    trace.need('wire', channel='sse', sid=sid, rid=prompt['rid'])
                    trace.need('receipt', sid=sid, rid=prompt['rid'], started=True)
                device.back_icon()
                trace('left-sending-chat', sid=sid, case=kind)
                device.open_seed(seed_title)
                device.enter(OTHER)
                device.wait_draft(api, sid_seed, OTHER)
                device.snap(kind + '-other-chat-new-draft')
                device.keyboard_back(OTHER)
                device.back_icon()
                device.open_seed(seed_title)
                device.snap(kind + '-other-chat-draft-restored')
                if kind == 'H':
                    trace.need('closed', channel='http', sid=sid, rid=prompt['rid'])
                    trace.need('closed', channel='sse', sid=sid, rid=prompt['rid'])
                    release_model(root, trace, api, sid, prompt['rid'], model_gate)
                    relay.release()
                    check(not trace.find('wire', channel='http', sid=sid, rid=prompt['rid'])
                          and not trace.find('wire', channel='sse', sid=sid, rid=prompt['rid']), 'H-confirmation-reached-device-wire')
                    title = row_title(api, sid)
                    device.back_icon()
                    ui = device.open_seed(title)
                    ui = device.see(lambda f: f.labeled('ack: ' + FIRST) is not None, 'H-late-reply-visible')
                    trace('reopened-after-late-receipt', sid=sid, title=title,
                          firstLetterDraftVisible=any(n.get('text') == FIRST for n in ui.fields()),
                          assistantReplyVisible=bool(ui.labeled('ack: ' + FIRST)), draft=digest(api.view(sid)['draft']))
                    device.snap('H-return-to-submitted-chat')
                    device.enter(OTHER)
                    device.wait_draft(api, sid, OTHER)
                    device.snap('H-new-draft-after-return')
                    device.keyboard_back(OTHER)
                    device.back_icon()
                    device.open_seed(title)
                    device.see(lambda f: any(n.get('text') == OTHER for n in f.fields()), 'H-new-draft-restored')
                    device.snap('H-new-draft-after-reopen')
                else:
                    wait('S-visible-reply', lambda: (snap := api.view(sid))['view']['running'] is False
                         and len(snap['view']['messages']) >= 2 and snap['view']['messages'][-1]['role'] == 'assistant')
                    title = row_title(api, sid)
                    in_place = device.see(lambda f: f.labeled('ack: ' + FIRST) is not None, 'S-in-place-reply-visible')
                    trace('S-in-place-reply', sid=sid, title=title,
                          userVisible=any(FIRST in n.get('text', '') for n in in_place.nodes),
                          draftVisible=any(n.get('text') == FIRST for n in in_place.fields()),
                          assistantReplyVisible=bool(in_place.labeled('ack: ' + FIRST)))
                    device.snap('S-in-place-reply')
                    relay.release()
                    device.back_icon()
                    ui = device.open_seed(title)
                    trace('normal-send-visible', sid=sid, title=title,
                          firstLetterVisible=any(n.get('text') == FIRST for n in ui.fields()), reply=bool(ui.labeled('ack: ' + FIRST)))
                    device.snap('S-normal-reply')
                    inventory(root, api, trace, 'S-one-normal-run')
                if kind == 'H':
                    inventory(root, api, trace, 'H-service-accepted-and-once')

            trace('case-finished', name=name)
        finally:
            adb('shell', 'am', 'force-stop', APP)
            adb('reverse', '--remove', endpoint)


def smoke(checkout, evidence):
    with backend(checkout, Trace(evidence / 'smoke')) as (api, root, _):
        sid, title = api.seed(Trace(evidence / 'smoke-seed'))
        snapshot = api.view(sid)
        check(snapshot['session']['id'] == sid and not snapshot['view']['running'], 'smoke-pi-snapshot')
        inventory(root, api, Trace(evidence / 'smoke-inventory'), 'smoke')
        print('Verified isolated real API + Pi + built-in fake provider; no Android UI claimed.')


def main():
    import sys
    mode, *args = sys.argv[1:]
    if mode == 'install':
        install(Path(args[0]), Path(args[1]))
    elif mode == 'smoke':
        smoke(Path(args[0]), Path(args[1]))
    elif mode == 'host-check':
        from first_check import self_test
        check(ReadingQa is not None and callable(adb) and callable(until), 'reading-qa-entry-unavailable')
        self_test()
    elif mode == 'self-test':
        from first_check import self_test
        self_test()
    else:
        try:
            case(mode, Path(args[0]), Path(args[1]))
        except Exception as failure:
            out = Path(args[1]) / mode
            out.mkdir(parents=True, exist_ok=True)
            row = {'event': 'probe-failed', 'case': mode, 'errorType': type(failure).__name__}
            with (out / 'timeline.jsonl').open('a') as log:
                log.write(json.dumps(row) + '\n')
            raise


if __name__ == '__main__':
    main()
