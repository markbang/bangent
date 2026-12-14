"""R23: R16's isolated Pi backend and loopback transport, without application hooks."""
from contextlib import closing, contextmanager, ExitStack
from hashlib import sha256
from http.client import HTTPConnection
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import signal
from select import select
import socket
import sqlite3
import subprocess
import sys
import tempfile
from threading import Event, RLock, Thread
from time import monotonic, sleep
import traceback
from uuid import uuid4
import runpy

from first_diagnostics import FAKE_KEY, FIXTURE_LOGIN as LOGIN, redact, save_stream

ROOT = Path(__file__).resolve().parent
reading = runpy.run_path(str(ROOT / 'reading-qa.py'))
ReadingQa, adb, until, require, Frame, APP, MAIN = (reading[k] for k in ('ReadingQa', 'adb', 'until', 'require', 'Frame', 'APP', 'MAIN_ACTIVITY'))
FIRST, OTHER = 'FirstLetter23', 'NextDraft23'
HOP = {'connection', 'transfer-encoding', 'content-length', 'keep-alive', 'accept-encoding'}
SESSIONS = '/api/sessions'
PROCESS_SECRETS = set()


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
            row = dict(seq=len(self.events), ms=round((monotonic() - self.start) * 1000), event=event, **data)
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
    def __init__(self, port, secrets=None):
        self.port = port
        self.jar = SimpleCookie()
        self.secrets = set() if secrets is None else secrets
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
        with closing(self.open(path, data)) as conn:
            response = conn.getresponse()
            check(response.status == status, f'api-{response.status}')
            for name, value in response.getheaders():
                if name.lower() == 'set-cookie':
                    self.jar.load(value)
                    self.secrets.update(cookie.value for cookie in self.jar.values())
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
        token = uuid4().hex
        secrets = PROCESS_SECRETS
        secrets.add(token)
        api, agent = Api(free_port(), secrets), free_port()
        check(api.port != agent, 'loopback-port-collision')
        env = dict(PATH=os.environ['PATH'], HOME=str(root / 'home'), MODEL_PROOF=str(root / 'calls'),
                   BANGENT_PROVIDER='pi', BANGENT_API_PORT=str(api.port), PORT=str(api.port), BANGENT_AGENT_PORT=str(agent),
                   BANGENT_AGENT_TOKEN=token, BANGENT_AGENT_URL=f'http://127.0.0.1:{agent}',
                   BANGENT_BASE_URL=api.origin, BANGENT_DB=str(root / 'db'), PI_CODING_AGENT_DIR=str(root / 'pi'),
                   BANGENT_ATTACHMENTS_ROOT=str(root / 'attachments'), BANGENT_WORKSPACE_ROOT=str(root / 'workspace'))

        def stopped(proc, name):
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
            trace('process-stopped', service=name, exit=proc.returncode)

        def start(name, *args):
            streams = {name: stack.enter_context(tempfile.TemporaryFile()) for name in ('stdout', 'stderr')}
            for stream, raw in streams.items():
                stack.callback(save_stream, raw, trace.out / f'{name}.{stream}.log', secrets)
            proc = stack.enter_context(subprocess.Popen(['bun', '--no-env-file', *args], cwd=checkout, env=env, **streams))
            stack.callback(stopped, proc, name)
            return proc, streams['stdout']

        def running(proc, name):
            check(proc.poll() is None, f'candidate-start:{name}:exit={proc.returncode}')

        def model_url():
            running(fixture, 'model')
            line, newline, _ = os.pread(model_stdout.fileno(), 4096, 0).partition(b'\n')
            return line.decode().strip() if newline else None

        fixture, model_stdout = start('model', '-e', MODEL)
        url = wait('model-start', model_url, seconds=6)
        check(re.fullmatch(r'http://127\.0\.0\.1:\d+/v1', url), 'model-loopback')
        upstream_port = int(url.rsplit(':', 1)[1].removesuffix('/v1'))
        model_gate = stack.enter_context(ModelGate(upstream_port, trace))
        (root / 'pi/models.json').write_text(json.dumps({'providers': {'fake': {
            'baseUrl': model_gate.origin, 'api': 'openai-completions', 'apiKey': FAKE_KEY,
            'models': [{'id': 'fake-1', 'input': ['text', 'image'], 'contextWindow': 128000, 'maxTokens': 4096}],
        }}}))
        (root / 'pi/settings.json').write_text(json.dumps({'defaultProvider': 'fake', 'defaultModel': 'fake-1'}))
        agent_proc, agent_stdout = start('agent', 'packages/agent/src/serve.ts')
        server, _ = start('server', 'packages/server/src/serve.ts')

        def ready():
            for proc, name in ((agent_proc, 'agent'), (server, 'server'), (fixture, 'model')):
                running(proc, name)
            try:
                healthy = api.read('/api/health').get('ok')
                return healthy and b'bangent provider: pi (fake/fake-1) (requested=pi, effective=pi)' in os.pread(agent_stdout.fileno(), 16384, 0)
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


def artifact(trace, name, value):
    raw = (json.dumps(value, indent=2) + '\n').encode()
    (trace.out / name).write_bytes(raw)
    return dict(filename=name, sha256=sha256(raw).hexdigest())


def inventory(root, api, trace, stage):
    page = api.read(SESSIONS + '?limit=100')
    records = {}
    with sqlite3.connect((root / 'db').as_uri() + '?mode=ro', uri=True) as db:
        rows = db.execute('SELECT session_id, draft, prompted, deleted_at, pi_session_file FROM sessions').fetchall()
    for sid, draft, prompted, deleted, filename in rows:
        record = dict(db=dict(sessionId=sid, draftHash=digest(draft), prompted=prompted, deleted=deleted))
        records[sid] = record
        entries = []
        if filename:
            file = Path(filename).resolve()
            check(file.is_relative_to(root.resolve() / 'pi') and file.is_file(), 'session-file-location')
            raw = file.read_bytes()
            for entry in (json.loads(line) for line in raw.splitlines() if line):
                item = {key: entry[key] for key in ('type', 'id', 'parentId', 'customType') if key in entry}
                if entry.get('customType') == 'bangent_prompt':
                    item['data'] = {key: entry['data'][key] for key in ('requestId', 'disposition')}
                if entry['type'] == 'message':
                    item['message'] = conversation([entry['message']])[0]
                entries.append(item)
            record['fileSha256'] = sha256(raw).hexdigest()
        record['sessionEntries'] = entries
        if deleted is None:
            snapshot = api.view(sid)
            view = snapshot['view']
            record['api'] = dict(sessionId=snapshot['session']['id'], title=snapshot['session']['title'],
                                 running=view['running'], receipts=view['promptReceipts'],
                                 messages=conversation(view['messages']), draftHash=digest(snapshot.get('draft', '')))
    calls_path = root / 'calls'
    calls = [json.loads(line) for line in calls_path.read_text().splitlines()] if calls_path.is_file() else []
    proof = dict(records=records, calls=calls,
                 listed=[dict(id=s['id'], title=s['title']) for s in page['sessions']])
    return trace('inventory', stage=stage, **artifact(trace, f'inventory-{stage}.json', proof))


class FixtureServer(ThreadingHTTPServer):
    """Own serving/handler threads and both sides of every open connection."""

    daemon_threads = True

    def __init__(self, handler, upstream, trace):
        super().__init__(('127.0.0.1', 0), handler)
        self.upstream, self.trace = upstream, trace
        self.cancelled, self.released = Event(), Event()
        self.sockets = set()
        self.socket_lock = RLock()
        self.thread = None
        self.handlers = []

    def process_request(self, request, address):
        # The serving thread alone owns this list until shutdown. Python's
        # ThreadingMixIn.server_close() does not wait for daemon handlers.
        self.handlers = [thread for thread in self.handlers if thread.is_alive()]
        handler = Thread(target=self.process_request_thread, args=(request, address),
                         daemon=self.daemon_threads, name=f'first-qa-handler-{self.server_port}')
        handler.start()
        self.handlers.append(handler)

    def get_request(self):
        conn, address = super().get_request()
        with self.socket_lock:
            if self.cancelled.is_set():
                conn.close()
                raise OSError('fixture-closing')
            self.sockets.add(conn)
        return conn, address

    def shutdown_request(self, request):
        with self.socket_lock:
            self.sockets.discard(request)
        super().shutdown_request(request)

    @contextmanager
    def connection(self):
        conn = HTTPConnection('127.0.0.1', self.upstream, timeout=45)
        sock = None
        try:
            with self.socket_lock:
                check(not self.cancelled.is_set(), 'fixture-closing')
                conn.connect()
                sock = conn.sock
                self.sockets.add(sock)
            yield conn
        finally:
            conn.close()
            with self.socket_lock:
                self.sockets.discard(sock)

    def __enter__(self):
        self.thread = Thread(target=self.serve_forever, kwargs={'poll_interval': .05},
                             name=f'first-qa-{self.server_port}')
        try:
            self.thread.start()
        except BaseException:
            self.server_close()
            raise
        try:
            check(self.thread.is_alive(), 'fixture-serving-thread')
            self.trace('listener-started', port=self.server_port)
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *_):
        self.cancelled.set()
        self.released.set()
        with self.socket_lock:
            for conn in self.sockets:
                try:
                    conn.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
                conn.close()
        try:
            self.shutdown()
            self.thread.join(timeout=5)
            deadline = monotonic() + 5
            for handler in self.handlers:
                handler.join(timeout=max(0, deadline - monotonic()))
        finally:
            self.server_close()
        check(not self.thread.is_alive() and not any(handler.is_alive() for handler in self.handlers)
              and not self.sockets, 'fixture-teardown-incomplete')
        self.trace('listener-stopped', port=self.server_port)

    def handle_error(self, *_):
        if not self.cancelled.is_set():
            self.trace('relay-error')
            print(redact(traceback.format_exc(), PROCESS_SECRETS), file=sys.stderr)


class Relay(FixtureServer):
    def __init__(self, port, trace, kind):
        super().__init__(Handler, port, trace)
        self.kind = kind
        self.origin = f'http://127.0.0.1:{self.server_port}'
        self.target = None
        self.submitted = Event()
        self.model_gate = None

    def release(self):
        self.trace('release')
        self.released.set()


def frames(stream):
    lines = []
    for line in iter(stream.readline, b''):
        lines.append(line)
        if not line.strip():
            data = b'\n'.join(x[5:].strip() for x in lines if x.startswith(b'data:'))
            yield b''.join(lines), json.loads(data) if data and data != b'[DONE]' else {}
            lines = []


class ModelGate(FixtureServer):
    def __init__(self, upstream, trace):
        super().__init__(ModelHandler, upstream, trace)
        self.target = None
        self.identity = {}
        self.origin = f'http://127.0.0.1:{self.server_port}/v1'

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
        with gate.connection() as conn:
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
                    gate.trace('model-computed', **gate.identity, text=gate.target, role=last['role'],
                               model=request['model'], replyId=event.get('id'))
                    check(gate.released.wait(45), 'model-gate-expired')
                    if gate.cancelled.is_set():
                        return
                self.wfile.write(packet)
                self.wfile.flush()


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
                    r.trace('closed', channel=channel, reason='client-eof', **data)
                    self.close_connection = True
                    return False
            except OSError:
                r.trace('closed', channel=channel, reason='socket-error', **data)
                self.close_connection = True
                return False
            if r.released.is_set():
                r.trace('resume', channel=channel, **data)
                return True
        r.trace('closed' if not r.cancelled.is_set() else 'teardown', channel=channel, **data)
        self.close_connection = True
        return False

    def stream(self, response, sid, endpoint, xid):
        r = self.server
        self.respond(response)
        r.trace('stream', sid=sid, xid=xid, status=response.status)
        pending = bytearray()
        for packet, event in frames(response):
            kind = event.get('type')
            if sid is None and kind in ('upsert', 'remove', 'ready', 'snapshot'):
                r.trace('rail', kind=kind, sid=event.get('session', {}).get('id', event.get('id')))
            receipt = endpoint == 'events' and kind == 'bangent_prompt_taken'
            fields = dict(sid=sid, rid=event.get('requestId'), xid=xid)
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
                self.wfile.flush()
                pending.clear()
            if packet:
                self.wfile.write(packet)
                self.wfile.flush()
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
        xid = uuid4().hex
        r.trace('request', xid=xid, source=source, method=self.command, path=path,
                host=self.headers.get('Host'), origin=self.headers.get('Origin'),
                localPort=self.connection.getsockname()[1], peerHost=self.client_address[0])
        fields = dict(sid=sid, xid=xid)
        if create:
            r.trace('create', source=source, xid=xid)
        elif prompt:
            obj = json.loads(body)
            fields.update(rid=obj['requestId'])
            r.submitted.set()
            r.trace('prompt', source=source, **fields, text=digest(obj['text']), body=sha256(body).hexdigest(),
                    plain=not obj.get('attachments') and not obj.get('behavior'))
            if r.model_gate is not None:
                r.model_gate.target = digest(obj['text'])
                r.model_gate.identity = dict(sid=sid, rid=obj['requestId'])
                if r.kind != 'H':
                    r.model_gate.released.set()
            if r.kind == 'I' and not r.released.is_set() and not self.hold('request', **fields):
                return
        elif draft:
            fields.update(draft=digest(json.loads(body)['draft']))
            r.trace('draft', source=source, **fields)
        elif self.command != 'GET' and path.startswith(SESSIONS):
            r.trace('other-write', sid=sid, xid=xid)
        with r.connection() as upstream:
            upstream.request(self.command, self.path, body or None,
                             {k: v for k, v in self.headers.items() if k.lower() not in HOP})
            r.trace('forward', **fields)
            response = upstream.getresponse()
            if response.getheader('Content-Type', '').startswith('text/event-stream'):
                self.stream(response, sid, endpoint, xid)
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
                r.trace('list', xid=xid, ids=[s['id'] for s in json.loads(answer)['sessions']])
            self.respond(response, answer)
            self.wfile.flush()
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
        xml_name = filename.removesuffix('.png') + '.xml'
        (self.out / xml_name).write_bytes(frame.xml)
        ime = adb('shell', 'dumpsys', 'input_method')
        shown = bool(re.search(r'mInputShown=true|mShowRequested=true', ime))
        self.trace('frame', name=name, filename=filename, sha256=sha256(pixels).hexdigest(),
                   xml=xml_name, xmlSha256=sha256(frame.xml).hexdigest(),
                   foreground='app' if focus == MAIN else 'other', keyboard=shown)
        return frame

    def see(self, predicate, label):
        def sample():
            frame = self.diagnostic_frame()
            return frame if frame is not None and self.foreground() == MAIN and predicate(frame) else None
        return until(label, sample)

    def type_text(self, text):
        super().type_text(text)
        if text == self.origin:
            self.typed(self.origin)
            self.snap('connect-address-entered')
            self.trace('connect-address-entered', frame='connect-address-entered')

    def click(self, label, fallback=None):
        choices = (label,) if fallback is None else (label, fallback)
        frame = self.see(lambda f: any(f.labeled(x) for x in choices), 'click:' + '|'.join(choices))
        node = next(match for choice in choices if (match := frame.labeled(choice)))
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
        xml_name = filename.removesuffix('.png') + '.xml'
        xml = frame.xml if frame else b'<hierarchy/>'
        (self.out / xml_name).write_bytes(xml)
        self.trace('frame', name=name, filename=filename, sha256=sha256(pixels).hexdigest(),
                   xml=xml_name, xmlSha256=sha256(xml).hexdigest(),
                   foreground='app' if focus and focus.startswith(APP + '/') else 'other', keyboard=keyboard_after)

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
    device.login()
    device.see(lambda f: f.labeled('Chats') or f.labeled('对话'), 'signed-in-sessions')


def release_model(root, trace, api, sid, rid, gate):
    expected = digest(FIRST)
    trace.need('model-computed', sid=sid, rid=rid, text=expected)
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


@contextmanager
def journey(relay):
    endpoint = f'tcp:{relay.server_port}'
    with ExitStack() as cleanup:
        adb('reverse', '--no-rebind', endpoint, endpoint)
        cleanup.callback(adb, 'reverse', '--remove', endpoint)
        cleanup.callback(adb, 'shell', 'am', 'force-stop', APP)
        mappings = [line.split() for line in adb('reverse', '--list').splitlines()]
        relay.trace('reverse', mappings=mappings, port=relay.server_port)
        check(any(row[-2:] == [endpoint, endpoint] for row in mappings), 'reverse-endpoint-not-observed')
        yield


def case(name, checkout, evidence):
    lang, kind = name.split('-')
    out = evidence / name
    trace = Trace(out)
    with backend(checkout, trace) as (api, root, model_gate):
        sid_seed, seed_title = api.seed(trace)
        with Relay(api.port, trace, kind) as relay:
            relay.model_gate = model_gate
            device = Device(out, relay.origin, trace)
            with journey(relay):
                run_journey(name, lang, kind, api, root, model_gate, relay, device, trace, sid_seed, seed_title)


def run_journey(name, lang, kind, api, root, model_gate, relay, device, trace, sid_seed, seed_title):
    adb('shell', 'pm', 'clear', APP)
    launch(device)
    device.prepare_language(lang)
    device.snap('language-and-seed')
    inventory(root, api, trace, 'seed-visible')

    if kind in ('C', 'CB'):
        device.click('New chat', '新对话')
        trace.need('hold', channel='create')
        sid = relay.target
        inventory(root, api, trace, 'create-held')
        if kind == 'CB':
            device.observe_system_back('C-system-back-pending')
            relay.release()
            wait('create-response-resolved', lambda: relay.trace.find('resume', channel='create', sid=sid)
                 or relay.trace.find('closed', channel='create', sid=sid))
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
            wait('create-response-resolved', lambda: relay.trace.find('resume', channel='create', sid=sid)
                 or relay.trace.find('closed', channel='create', sid=sid))
            frame = device.see(lambda f: f.labeled(seed_title) or f.labeled('New chat') or f.labeled('新对话'), 'C-post-late-create')
            is_seed = frame.labeled(seed_title) is not None and (frame.labeled('Message Bangent…') or frame.labeled('给 Bangent 发消息…')) is not None
            trace('late-create-page', sid=sid, page='seed' if is_seed else 'new-chat', seedDraftVisible=any(n.get('text') == OTHER for n in frame.fields()))
            device.snap('C-after-late-create')
            device.back_icon()
            device.open_seed(seed_title)
            device.chat(seed_title)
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
        inventory(root, api, trace, 'D-list-state')
        title = row_title(api, sid)
        candidates = [n for n in listing.nodes if n.get('clickable') == 'true' and
                      (n.get('text') == title or n.get('text', '').startswith((title + ',', title + '\n')))]
        if len(candidates) == 1:
            device.tap(candidates[0])
            device.chat(title)
            device.snap('D-first-draft-reopened')
            device.back_icon()
        device.open_seed(seed_title)
        device.enter(OTHER)
        device.wait_draft(api, sid_seed, OTHER)
        device.snap('D-existing-chat-new-draft')
        device.keyboard_back(OTHER)
        device.back_icon()
        device.open_seed(seed_title)
        device.chat(seed_title)
        device.snap('D-existing-draft-after-reopen')
        inventory(root, api, trace, 'D-unsent-and-findable-reference')

    elif kind == 'I':
        device.click('New chat', '新对话')
        sid = trace.need('created', source='android')['sid']
        device.chat(row_title(api, sid))
        device.enter(FIRST)
        device.snap('I-before-send')
        device.send()
        event = trace.need('prompt', source='android', sid=sid)
        check(event['plain'], 'I-not-plain-ordinary-text')
        trace.need('hold', channel='request', sid=sid, rid=event['rid'])
        inventory(root, api, trace, 'I-request-held')
        device.snap('I-request-withheld-before-leave')
        device.back_icon()
        device.open_seed(seed_title)
        device.enter(OTHER)
        device.wait_draft(api, sid_seed, OTHER)
        device.snap('I-next-chat-draft')
        device.keyboard_back(OTHER)
        device.back_icon()
        device.open_seed(seed_title)
        device.chat(seed_title)
        device.snap('I-seed-new-draft-restored')
        trace.need('closed', channel='request', sid=sid, rid=event['rid'])
        inventory(root, api, trace, 'I-client-request-not-forwarded')

    elif kind in ('H', 'S'):
        device.click('New chat', '新对话')
        sid = trace.need('created', source='android')['sid']
        device.chat(row_title(api, sid))
        device.enter(FIRST)
        device.snap(kind + '-before-send')
        device.send()
        prompt = trace.need('prompt', source='android', sid=sid)
        check(prompt['plain'], kind + '-not-plain-ordinary-text')
        if kind == 'H':
            trace.need('hold', channel='http', sid=sid, rid=prompt['rid'])
            trace.need('receipt', sid=sid, rid=prompt['rid'], started=True)
            trace.need('hold', channel='sse', sid=sid, rid=prompt['rid'])
            inventory(root, api, trace, 'H-confirmations-held')
            device.snap('H-both-confirmations-withheld')
        else:
            trace.need('wire', channel='http', sid=sid, rid=prompt['rid'])
            trace.need('wire', channel='sse', sid=sid, rid=prompt['rid'])
            trace.need('receipt', sid=sid, rid=prompt['rid'], started=True)
            wait('S-visible-reply', lambda: (snap := api.view(sid))['view']['running'] is False
                 and len(snap['view']['messages']) >= 2 and snap['view']['messages'][-1]['role'] == 'assistant')
            device.see(lambda f: f.labeled('ack: ' + FIRST) is not None, 'S-in-place-reply-visible')
            device.snap('S-in-place-reply')
            trace('run-settled', sid=sid, rid=prompt['rid'])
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
            device.chat(title)
            device.snap('H-new-draft-after-reopen')
        else:
            title = row_title(api, sid)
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


def smoke(checkout, evidence):
    with backend(checkout, trace := Trace(evidence / 'smoke')) as (api, root, _):
        sid, title = api.seed(trace)
        rid = trace.find('seed', sid=sid)[0]['rid']
        snapshot = api.view(sid)
        inventory(root, api, trace, 'smoke')
        proof = json.loads((trace.out / 'inventory-smoke.json').read_text())
        row = proof['records'][sid]
        turns = [m for m in conversation(snapshot['view']['messages']) if m[0] in ('user', 'assistant')]
        check(settled(snapshot, rid) and turns == [['user', digest(title), None, None, None],
                                                   ['assistant', digest('ack: ' + title), 'fake', 'fake-1', 'stop']],
              'smoke-pi-snapshot')
        check(row['db']['prompted'] == 1 and any(e.get('customType') == 'bangent_prompt'
              and e['data'] == {'requestId': rid, 'disposition': 'started'} for e in row['sessionEntries']),
              'smoke-persisted-receipt')
        check(len(proof['calls']) == 1 and proof['calls'][0][1:] == ['fake-1', 'user', digest(title)],
              'smoke-fake-provider-call')
    print('Verified isolated real API + Pi + built-in fake provider; no Android UI claimed.')


def main():
    def interrupted(*_):
        raise RuntimeError('qa-interrupted')

    signal.signal(signal.SIGTERM, interrupted)
    mode, *args = sys.argv[1:]
    if mode == 'install':
        install(Path(args[0]), Path(args[1]))
    elif mode == 'smoke':
        smoke(Path(args[0]), Path(args[1]))
    elif mode == 'host-check':
        from first_host_test import device_click_test, diagnostics_test, gate_test, handler_join_test, relay_test
        check(ReadingQa is not None and callable(adb) and callable(until), 'reading-qa-entry-unavailable')
        device_click_test()
        gate_test()
        relay_test()
        handler_join_test()
        diagnostics_test()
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
    try:
        main()
    except Exception:
        print(redact(traceback.format_exc(), PROCESS_SECRETS), file=sys.stderr, end='')
        raise SystemExit(1) from None
