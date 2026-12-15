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
from stat import S_ISREG
import subprocess
import sys
import tempfile
from threading import Event, RLock, Thread
from time import monotonic, sleep
import traceback
from uuid import uuid4
from xml.etree import ElementTree as ET
import runpy

from first_check import (FIRST, OTHER, FRESH, LATE_FRAMES, chat_rows, create_consumption, create_return,
                         issued_to, list_page, page_identity, read_source, startup_proven, valid_listing)
from first_diagnostics import FAKE_KEY, FIXTURE_LOGIN as LOGIN, redact, save_stream

ROOT = Path(__file__).resolve().parent
reading = runpy.run_path(str(ROOT / 'reading-qa.py'))
ReadingQa, adb, until, require, Frame, APP, MAIN = (reading[k] for k in ('ReadingQa', 'adb', 'until', 'require', 'Frame', 'APP', 'MAIN_ACTIVITY'))
HOP = {'connection', 'transfer-encoding', 'content-length', 'keep-alive', 'accept-encoding'}
SESSIONS = '/api/sessions'
PROCESS_SECRETS = set()


class ObservationUnavailable(RuntimeError):
    pass


def acquire(channel):
    # No device source binds a privacy guarantee to the object being acquired.
    # Only the host tests substitute a synthetic source. Never fall back to adb.
    raise ObservationUnavailable('capture-source-unproven:' + channel)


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
        self.channel = None
        self.artifacts = {}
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

    def open(self, path, data=None, accept='application/json', method=None):
        conn = HTTPConnection('127.0.0.1', self.port, timeout=35)
        headers = {'Origin': self.origin, 'User-Agent': 'FirstHostControl', 'Accept': accept}
        if self.jar:
            headers.update(Cookie='; '.join(f'{k}={v.value}' for k, v in self.jar.items()),
                           **{'x-csrf-token': self.jar['bangent_csrf'].value})
        if data is not None:
            headers['Content-Type'] = 'application/json'
        conn.request(method or ('GET' if data is None else 'POST'), path, None if data is None else json.dumps(data), headers)
        return conn

    def read(self, path, data=None, status=200, method=None):
        with closing(self.open(path, data, method=method)) as conn:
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
            if name == 'server':
                # No server diagnostics are needed for the health probe or for the auth boundary.
                proc = stack.enter_context(subprocess.Popen(['bun', '--no-env-file', *args], cwd=checkout, env=env,
                                                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
                stack.callback(stopped, proc, name)
                return proc, None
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
        trace('backend', provider='pi', model='fake/fake-1', attempt=uuid4().hex, service=uuid4().hex)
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
    trace.artifacts[name] = raw
    return dict(filename=name, sha256=sha256(raw).hexdigest())


def session_file_evidence(root, filename, record):
    api = record.get('api', {})
    pre_prompt = (record['db']['prompted'] == 0 and api.get('running') is False
                  and api.get('host') == 'running' and api.get('receipts') == [] and api.get('messages') == [])
    if filename is None:
        check(pre_prompt, 'session-file-missing-with-prompt-evidence')
        return dict(sessionFile={'status': 'unallocated'}, sessionEntries=[])
    check(isinstance(filename, str) and bool(filename), 'session-file-location')
    home = root.resolve() / 'pi'
    file = Path(filename)
    check(file.is_absolute() and file.is_relative_to(home / 'sessions') and len(file.relative_to(home).parts) >= 3
          and file.suffix == '.jsonl'
          and file.resolve() == file and file.parent.is_dir(), 'session-file-location')
    relative = file.relative_to(home).as_posix()
    try:
        mode = file.lstat().st_mode
    except FileNotFoundError:
        check(pre_prompt, 'session-file-missing-with-prompt-evidence')
        return dict(sessionFile={'status': 'allocated-not-written', 'path': relative}, sessionEntries=[])
    check(S_ISREG(mode), 'session-file-location')
    raw = file.read_bytes()
    parsed = [json.loads(line) for line in raw.splitlines() if line]
    check(bool(parsed) and all(isinstance(entry, dict) and isinstance(entry.get('type'), str) for entry in parsed)
          and parsed[0]['type'] == 'session' and bool(parsed[0].get('id')), 'session-file-invalid')
    entries = []
    for entry in parsed:
        item = {key: entry[key] for key in ('type', 'id', 'parentId', 'customType') if key in entry}
        if entry.get('customType') == 'bangent_prompt':
            item['data'] = {key: entry['data'][key] for key in ('requestId', 'disposition')}
        if entry['type'] == 'message':
            item['message'] = conversation([entry['message']])[0]
        entries.append(item)
    return dict(sessionFile={'status': 'written', 'path': relative}, sessionEntries=entries,
                fileSha256=sha256(raw).hexdigest())


def inventory(root, api, trace, stage):
    page = api.read(SESSIONS + '?limit=100')
    check(isinstance(page.get('sessions'), list) and 'nextCursor' in page, 'session-list-invalid')
    listed = [dict(id=s['id'], title=s['title']) for s in page['sessions']]
    cursor = page['nextCursor']
    check(valid_listing(listed) and (cursor is None or isinstance(cursor, str) and cursor), 'session-list-invalid')
    records = {}
    with closing(sqlite3.connect((root / 'db').as_uri() + '?mode=ro', uri=True)) as db:
        rows = db.execute('SELECT session_id, draft, prompted, deleted_at, pi_session_file FROM sessions').fetchall()
    for sid, draft, prompted, deleted, filename in rows:
        record = dict(db=dict(sessionId=sid, draftHash=digest(draft), prompted=prompted, deleted=deleted))
        if deleted is None:
            snapshot = api.view(sid)
            view = snapshot['view']
            record['api'] = dict(sessionId=snapshot['session']['id'], title=snapshot['session']['title'],
                                 running=view['running'], host=view['host']['status'], receipts=view['promptReceipts'],
                                 messages=conversation(view['messages']), draftHash=digest(snapshot.get('draft', '')))
        record.update(session_file_evidence(root, filename, record))
        records[sid] = record
    calls_path = root / 'calls'
    calls = [json.loads(line) for line in calls_path.read_text().splitlines()] if calls_path.is_file() else []
    proof = dict(records=records, calls=calls, listed=listed, nextCursor=cursor)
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


class LoginWindow:
    """One setup owner, one seed and one fresh login in the case's private SQLite database."""

    def __init__(self, root, seed, origin, trace):
        self.file = root / 'db'
        self.identity = self.file.lstat()
        check(S_ISREG(self.identity.st_mode), 'login-db-file')
        self.seed, self.trace = seed, trace
        backend, = trace.find('backend')
        self.scope = dict(attempt=backend['attempt'], service=backend['service'], origin=origin)
        self.before = self.rows()
        check(len(self.before) == 1, 'login-setup-not-isolated')
        self.owner = self.before[0][1]
        self.account = None

    def check_list(self):
        check(self.account is not None and self.rows() == self.account['after'], 'login-list-source-changed')

    def rows(self):
        check(os.path.samestat(self.identity, self.file.lstat()), 'login-db-replaced')
        with closing(sqlite3.connect(self.file.as_uri() + '?mode=ro', uri=True)) as db:
            db.execute('BEGIN')
            owners = db.execute('SELECT user_id FROM users WHERE email = ? AND (SELECT count(*) FROM users) = 1',
                                (LOGIN['email'].strip().lower(),)).fetchall()
            check(len(owners) == 1, 'login-unexpected-owner')
            owner = owners[0][0]
            check(db.execute('SELECT session_id, user_id FROM sessions').fetchall() == [(self.seed, owner)],
                  'login-seed-owner')
            rows = [list(row) for row in db.execute('SELECT rowid, user_id FROM auth_sessions ORDER BY rowid')]
            check(all(user == owner for _, user in rows), 'login-authorization-owner')
            return rows

    def begin(self):
        check(self.account is None and self.rows() == self.before, 'login-before-changed')

    def finish(self, xid):
        after = self.rows()
        check(self.account is None and issued_to(self.owner, self.before, after), 'login-issuance-unproven')
        end = self.trace('auth-boundary', xid=xid)
        self.account = dict(**self.scope, xid=xid, at=end['seq'], before=self.before, after=after)
        artifact(self.trace, 'owner-issuance.json', self.account)


def splice_stream(source, destination, remaining=None):
    # Linux socket -> pipe -> socket. No Python buffer, file, body parser or read fallback.
    reader, writer = os.pipe()
    try:
        while remaining != 0:
            check(select([source], [], [], 45)[0], 'opaque-source-timeout')
            count = os.splice(source.fileno(), writer, remaining or 65536)
            if not count:
                check(remaining is None, 'opaque-short-body')
                return
            if remaining is not None:
                remaining -= count
            while count:
                check(select([], [destination], [], 45)[1], 'opaque-destination-timeout')
                written = os.splice(reader, destination.fileno(), count)
                check(written, 'opaque-short-write')
                count -= written
    finally:
        os.close(reader)
        os.close(writer)


class Relay(FixtureServer):
    def __init__(self, port, trace, kind):
        super().__init__(Handler, port, trace)
        self.login = None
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
    rbufsize = 0  # Header parsing must not prefetch a rejected request body.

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
        deadline = monotonic() + (22 if r.kind == 'S' and channel == 'http' else 45)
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
            lifecycle = endpoint == 'events' and r.kind == 'S' and kind in ('agent_start', 'agent_settled', 'bangent_reset')
            fields = dict(sid=sid, rid=event.get('requestId'), xid=xid)
            if (receipt or lifecycle) and r.kind in ('H', 'S'):
                cursor = next((line[3:].strip() for line in packet.splitlines() if line.startswith(b'id:')), b'')
                fields.update(recordType=kind, eventIdHash=sha256(cursor).hexdigest(), packetHash=sha256(packet).hexdigest())
            if lifecycle:
                r.trace('lifecycle', **fields)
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
            if receipt or lifecycle:
                r.trace('wire', channel='sse' if receipt else 'lifecycle', **fields)

    def response_status(self, sock, xid):
        # Observe only the status prefix. Leave headers and body in the kernel, including on 401.
        deadline = monotonic() + 45
        while monotonic() < deadline:
            check(select([sock], [], [], max(0, deadline - monotonic()))[0], 'status-timeout')
            prefix = sock.recv(12, socket.MSG_PEEK)
            check(prefix, 'status-eof')
            if len(prefix) == 12:
                check(re.fullmatch(rb'HTTP/1\.[01] [2-5][0-9]{2}', prefix), 'status-invalid')
                status = int(prefix[-3:])
                self.server.trace('unauthorized' if status == 401 else 'response-status', xid=xid, status=status)
                return status
            sleep(.005)
        raise RuntimeError('status-timeout')

    def preparation(self, window):
        r, path = self.server, self.path
        self.close_connection = True
        login = path == '/api/auth/login'
        state = path == '/api/auth/state'
        lengths = self.headers.get_all('Content-Length', [])
        try:
            check(hasattr(os, 'splice') and window.scope['origin'] == r.origin and self.command == ('POST' if login else 'GET')
                  and self.client_address[0] == '127.0.0.1' and self.connection.getsockname()[1] == r.server_port
                  and self.headers.get_all('Host') == [r.origin.removeprefix('http://')]
                  and self.headers.get_all('Origin') == [r.origin]
                  and self.headers.get('User-Agent', '').startswith('Bangent-Android/')
                  and not any(k in self.headers for k in ('Authorization', 'Transfer-Encoding', 'Expect')),
                  'preparation-endpoint')
            if login:
                check(len(lengths) == 1 and re.fullmatch('[1-9][0-9]{0,4}', lengths[0])
                      and self.headers.get_content_type() == 'application/json', 'login-framing')
            else:
                check(lengths in ([], ['0']), 'preparation-body')
            xid = uuid4().hex
            with r.trace.lock:
                if login or state:
                    actions = ['connect', 'sign-in'] if login else ['connect']
                    paths = ['/api/health', '/api/auth/state'] if login else ['/api/health']
                    check('Cookie' not in self.headers and 'x-csrf-token' not in self.headers
                          and not r.trace.find('probe-unresolved') and not r.trace.find('startup-failed')
                          and [e['name'] for e in r.trace.find('startup-action')] == actions
                          and [e['path'] for e in r.trace.find('request')] == paths, 'preparation-sequence')
                else:
                    check(window.account is not None, 'navigation-before-login')
                r.trace('request', xid=xid, source='android', method=self.command, path=path,
                        host=self.headers['Host'], origin=r.origin, localPort=r.server_port, peerHost='127.0.0.1')
            if login:
                window.begin()
            with r.connection() as upstream:
                headers = {k: v for k, v in self.headers.items() if k.lower() not in HOP}
                headers['Connection'] = 'close'
                if login:
                    headers['Content-Length'] = lengths[0]
                upstream.request(self.command, path, headers=headers)
                if login:
                    splice_stream(self.connection, upstream.sock, int(lengths[0]))
                status = self.response_status(upstream.sock, xid)
                if login and status == 200:
                    window.finish(xid)
                splice_stream(upstream.sock, self.connection)
        except Exception:
            r.trace('probe-unresolved', reason='preparation-unproven')

    def relay(self):
        r = self.server
        path = self.path.split('?')[0]
        if getattr(r, 'login', None) is not None and self.path in (
                '/api/auth/state', '/api/auth/login', '/api/projects', '/api/settings', '/api/settings/extensions'):
            return self.preparation(r.login)
        if not (path == '/api/health' or path == SESSIONS or path.startswith(SESSIONS + '/')):
            self.close_connection = True
            r.trace('probe-unresolved', reason='request-content-unproven')
            return
        match = re.fullmatch(r'/api/sessions/([^/]+)(?:/(.+))?', path)
        sid, endpoint = match.groups() if match else (None, None)
        client = self.headers.get('user-agent', '')
        source = 'android' if client.startswith('Bangent-Android/') else 'host' if client == 'FirstHostControl' else 'unknown'
        create = self.command == 'POST' and path == SESSIONS
        prompt = self.command == 'POST' and endpoint == 'prompt'
        draft = self.command == 'PUT' and endpoint == 'draft'
        snap = self.command == 'GET' and sid and endpoint is None
        size = int(self.headers.get('Content-Length', '0'))
        check(size >= 0 and not self.headers.get('Transfer-Encoding'), 'body-framing')
        check(not size or create or prompt or draft, 'unexpected-body')
        body = bytearray()
        while len(body) < size:
            part = self.rfile.read(size - len(body))
            check(part, 'body-framing')
            body.extend(part)
        body = bytes(body)
        xid = uuid4().hex
        meta = {}
        if path == SESSIONS and self.command == 'GET':
            meta['subscription'] = self.headers.get('Accept') == 'text/event-stream'
            if r.login is not None and not meta['subscription'] and not r.trace.find('list'):
                r.login.check_list()
        if r.kind in ('C', 'CB', 'H', 'S') and endpoint == 'events' and self.headers.get('last-event-id'):
            meta['lastEventIdHash'] = digest(self.headers['last-event-id'])
        r.trace('request', xid=xid, source=source, method=self.command, path=path,
                host=self.headers.get('Host'), origin=self.headers.get('Origin'),
                localPort=self.connection.getsockname()[1], peerHost=self.client_address[0], **meta)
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
                if r.kind not in ('H', 'S'):
                    r.model_gate.released.set()
            if r.kind == 'I':
                # Even teardown wakes gates. This case must never fall through to an upstream POST.
                self.hold('request', **fields)
                self.close_connection = True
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
            if getattr(r, 'login', None) is not None and self.response_status(upstream.sock, xid) == 401:
                self.close_connection = True
                splice_stream(upstream.sock, self.connection)
                return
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
                if r.kind in ('H', 'S') and not r.released.is_set() and not self.hold(channel, **fields):
                    return
            elif draft:
                r.trace('draft-ack', **fields, status=response.status)
                channel = 'draft'
            elif snap:
                result = json.loads(answer) if response.status == 200 else {}
                view = result.get('view', {})
                fields.update(receipts=view.get('promptReceipts', []), draft=digest(result.get('draft', '')))
                if r.kind in ('C', 'CB', 'D', 'I', 'H', 'S'):
                    fields.update(running=view.get('running'), messages=conversation(view.get('messages', [])))
                    session = result.get('session', {})
                    fields.update(responseSid=session.get('id'), titleHash=digest(session.get('title') or ''),
                                  cursorHash=digest(result.get('cursor') or ''))
                r.trace('snapshot', **fields, status=response.status)
                channel = 'snapshot'
                if r.kind == 'H' and sid == r.target and r.submitted.is_set() and not r.released.is_set():
                    if not self.hold(channel, **fields):
                        return
            elif path == SESSIONS and self.command == 'GET' and response.status == 200:
                rows = json.loads(answer)['sessions']
                r.trace('list', xid=xid, rows=[dict(id=s['id'], titleHash=digest(s['title'])) for s in rows])
                channel = 'list'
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


def late_samples(trace, sid, xid, target_title):
    deadline = monotonic() + 12
    while monotonic() < deadline and not create_return(trace.events, sid, xid):
        sleep(.1)
    boundary = create_return(trace.events, sid, xid) or {}
    for name in LATE_FRAMES:
        if name == LATE_FRAMES[1] and boundary.get('event') == 'wire':
            deadline = monotonic() + 12
            while monotonic() < deadline and not create_consumption(trace.events, boundary, sid, target_title):
                sleep(.1)
        yield name, boundary


class Device:
    # Do not inherit the reader's dump, screenshot, logcat or failure fallbacks.
    tap = staticmethod(ReadingQa.tap)
    type_text = staticmethod(ReadingQa.type_text)
    back = staticmethod(ReadingQa.back)
    launch = staticmethod(ReadingQa.launch)

    def __init__(self, out, origin, trace):
        self.out = out
        self.origin, self.trace = origin, trace
        self.index = 0

    def foreground(self):
        return reading['foreground_activity'](acquire('activity'))

    def diagnostic_frame(self):
        return acquire('business-tree')

    def capture_page(self, name):
        filename = f'frame-{self.index:02d}-{name}'
        self.index += 1
        evidence, errors = {}, []

        def probe(label, read):
            try:
                return read()
            except ObservationUnavailable:
                raise
            except Exception as failure:
                errors.append(f'{label}:{type(failure).__name__}')
                return None

        if name == 'language-and-seed' or self.trace.out.name.endswith(('-H', '-S')):
            self.trace('capture-start', name=name)
            evidence['pid'] = probe('pid', lambda: adb('shell', 'pidof', APP))
        before = probe('foreground-before', self.foreground)
        frame = probe('xml', self.diagnostic_frame)
        if frame is not None:
            xml = filename + '.xml'
            (self.out / xml).write_bytes(frame.xml)
            evidence.update(xml=xml, xmlSha256=sha256(frame.xml).hexdigest())
        else:
            raise ObservationUnavailable('business-tree-unavailable')
        pixels = probe('png', lambda: acquire('business-pixels'))
        if pixels and pixels.startswith(b'\x89PNG\r\n\x1a\n'):
            png = filename + '.png'
            (self.out / png).write_bytes(pixels)
            evidence.update(filename=png, sha256=sha256(pixels).hexdigest())
        else:
            errors.append('png-unavailable')
        focus = probe('foreground-after', self.foreground)
        if not focus or before != focus:
            errors.append('foreground-not-stable')
        ime = probe('ime', lambda: acquire('ime'))
        event = self.trace('frame', name=name, activity=focus, foreground='app' if focus == MAIN else 'other',
                           keyboard=None if ime is None else bool(re.search(r'mInputShown=true|mShowRequested=true', ime)),
                           captureErrors=errors, **evidence)
        return frame, event

    def snap(self, name):
        frame, event = self.capture_page(name)
        check(not event['captureErrors'] and event['foreground'] == 'app', f'ui-unavailable:{name}')
        return frame

    def late_create_page(self, sid, xid, seed_id, seed_title, target_title):
        for name, boundary in late_samples(self.trace, sid, xid, target_title):
            self.trace('capture-start', name=name)
            frame, event = self.capture_page(name)
            page = page_identity(frame.root if frame else None, event.get('activity'), seed_title, target_title)
            self.trace('late-create-page', name=name, sid=sid, xid=xid, seed=seed_id, boundarySeq=boundary.get('seq'),
                       frameSeq=event['seq'], page=page, displayedSid={'seed': seed_id, 'created': sid}.get(page))
        return frame, event

    def reopen_after_create(self, frame, event, seed_title, lang):
        if event['foreground'] != 'app':
            self.launch()
            frame = self.see(lambda f: bool(f.nodes), 'foreground-restored')
        if frame and not list_page(frame.root, lang):
            self.trace('late-create-back')
            self.back_icon()
            # A late push stacks the new chat above the existing chat, not directly above the list.
            previous = self.snap('C-first-back')
            if not list_page(previous.root, lang):
                self.back_icon()
        self.snap('C-returned-to-list')
        self.open_seed(seed_title)
        self.snap('C-seed-draft-restored')

    def see(self, predicate, label):
        def sample():
            frame = self.diagnostic_frame()
            return frame if frame is not None and self.foreground() == MAIN and predicate(frame) else None
        return until(label, sample)

    def click(self, label, fallback=None, before_tap=None):
        choices = (label,) if fallback is None else (label, fallback)
        frame = self.see(lambda f: any(f.labeled(x) for x in choices), 'click:' + '|'.join(choices))
        node = next(match for choice in choices if (match := frame.labeled(choice)))
        check(node.get('enabled') != 'false', f'disabled:{label}')
        if before_tap:
            before_tap()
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
        self.trace('send-touch-start')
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

    def observe_reply(self, name):
        # Keep the very first dump, including loading, wrong pages and missing editors.
        for index in range(3):
            frame, _ = self.capture_page(name if index == 0 else f'{name}-retry-{index}')
            if frame and frame.labeled('ack: ' + FIRST):
                break

    def reopen_reply(self, title, name):
        listing = self.snap(name + '-list')
        rows = chat_rows(listing.root, title)
        check(len(rows) == 1, 'reopen-row-unproven:' + name)
        self.trace('reopen-touch', name=name, titleHash=digest(title))
        self.tap(rows[0].attrib)
        self.observe_reply(name)

    def replace_first_draft(self):
        page = self.see(lambda f: len(f.fields()) == 1, 'replacement-editor')
        field, = page.fields()
        self.trace('replace-touch', draft=digest(FRESH))
        self.tap(field)
        if field.get('text'):
            adb('shell', 'input', 'keyevent', 'KEYCODE_MOVE_END', *(['KEYCODE_DEL'] * len(field['text'])))
        self.type_text(FRESH)
        self.typed(FRESH)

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
        ime_before = acquire('ime')
        keyboard_before = bool(re.search(r'mInputShown=true|mShowRequested=true', ime_before))
        adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
        frame, captured = self.capture_page(name)
        focus, keyboard_after = captured['activity'], captured['keyboard']
        if captured['captureErrors']:
            result = 'unknown'
        elif keyboard_before and not keyboard_after and focus == MAIN:
            result = 'keyboard-dismissed'
        elif focus == MAIN and (list_page(frame.root, 'zh') or list_page(frame.root, 'en')):
            result = 'sessions'
        elif focus.startswith(APP + '/'):
            result = 'other-app-page'
        else:
            result = 'left-app'
        self.trace('system-back', phase='create-pending', result=result, activity=focus,
                   keyboardBefore=keyboard_before, keyboardAfter=keyboard_after)

    def resume_after_back(self):
        if self.foreground() != MAIN:
            self.launch()
        page = self.see(lambda f: f.labeled('New chat') or f.labeled('新对话'), 'post-system-back-list')
        check(page.labeled('New chat') is not None or page.labeled('新对话') is not None, 'post-back-list')

    def wait_draft(self, api, sid, text):
        marker = digest(text)
        wait('draft-persisted', lambda: self.trace.find('draft-ack', sid=sid, draft=marker)
             and api.view(sid).get('draft') == text)
        self.trace('draft-persisted', sid=sid, draft=marker)

    def keyboard_back(self, text):
        adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
        frame = self.see(lambda f: any(n.get('text') == text for n in f.fields()), 'IME-dismiss-with-draft')
        check(self.foreground() == MAIN, 'ime-dismiss-left-app')
        keyboard_after = bool(re.search(r'mInputShown=true|mShowRequested=true', acquire('ime')))
        self.trace('system-back', phase='ime-dismissal', result='keyboard-dismissed' if not keyboard_after else 'keyboard-still-open',
                   foreground='app' if self.foreground() == MAIN else 'other', keyboardAfter=keyboard_after,
                   draft=digest(text), page='chat')
        check(not keyboard_after, 'IME-back-did-not-hide-keyboard')
        self.snap('keyboard-dismissed')
        return frame


def install(checkout, out):
    acquire('device-preflight')
    serial = adb('get-serialno')
    check(re.fullmatch(r'emulator-\d+', serial) is not None and Path('/dev/kvm').is_char_device()
          and adb('shell', 'getprop', 'ro.build.version.sdk') == '35'
          and adb('shell', 'getprop', 'ro.product.cpu.abi') == 'x86_64', 'device-not-api35-kvm-x86')
    apk = checkout / 'apps/android/app/build/outputs/apk/debug/app-debug.apk'
    expected = sha256(apk.read_bytes()).hexdigest()
    check(read_source(out / 'source.tsv').get('debug-apk-sha256') == expected, 'apk-hash-source')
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


def error_code(error):
    if isinstance(error, ObservationUnavailable):
        return 'capture-source-unproven'
    if isinstance(error, subprocess.TimeoutExpired):
        return 'adb-timeout'
    if isinstance(error, ET.ParseError):
        return 'invalid-xml'
    if isinstance(error, RuntimeError):
        for marker, reason in (('device offline', 'device-offline'), ('no devices', 'device-unavailable'),
                               ('could not get idle state', 'not-idle'), ('null root', 'null-root'),
                               ('Timed out:', 'wait-timeout'), ('qa-interrupted', 'interrupted')):
            if marker in str(error):
                return reason
    return 'command-error'


class Startup:
    def __init__(self, device):
        self.device, self.trace = device, device.trace
        self.phase = 'clear'
        self.pid = None

    def command(self, name, *args, timeout=15):
        self.phase = name
        self.trace('startup-command', name=name)
        try:
            raw = adb('shell', *args, timeout=timeout)
            ok = raw == 'Success' if name == 'clear' else re.findall(r'(?m)^Status: (.*)$', raw) == ['ok']
        except Exception as failure:
            self.trace('startup-result', name=name, result=error_code(failure))
            raise
        self.trace('startup-result', name=name, result='ok' if ok else 'rejected')
        check(ok, 'startup-rejected:' + name)

    def tap(self, role, text=None):
        self.phase = role

        def target():
            # Only an action-ready, content-free target is eligible. Never inspect a form or a frame.
            item = acquire('target-' + role)
            if item is None:
                return None
            if (not isinstance(item, dict) or set(item) != {'activity', 'pid', 'role', 'bounds', 'enabled', 'keyboard'}
                    or item['role'] != role or item['activity'] != MAIN or item['enabled'] is not True
                    or type(item['keyboard']) is not bool or not isinstance(item['pid'], str)
                    or not re.fullmatch('[1-9][0-9]{0,7}', item['pid']) or self.pid not in (None, item['pid'])):
                raise ObservationUnavailable('target-unproven')
            self.pid = item['pid']
            bounds = item['bounds']
            if (not isinstance(bounds, list) or len(bounds) != 4 or not all(type(v) is int for v in bounds)
                    or not (0 <= bounds[0] < bounds[2] <= 1080 and 0 <= bounds[1] < bounds[3] <= 2400)):
                raise ObservationUnavailable('bounds-unproven')
            return item

        item = until('action target', target)
        if role in ('connect', 'sign-in'):
            if item['keyboard']:
                self.device.back()
                item = until('action target after IME', target)
                if item['keyboard']:
                    raise ObservationUnavailable('keyboard-state-unproven')
            self.trace('startup-action', name=role)
        self.device.tap({'bounds': '[%d,%d][%d,%d]' % tuple(item['bounds'])})
        if text is not None:
            if target() is None:
                raise ObservationUnavailable('input-target-lost')
            self.device.type_text(text)

    def login(self):
        self.command('clear', 'pm', 'clear', APP)
        self.command('start', 'am', 'start', '-W', '-n', f'{APP}/.MainActivity', timeout=30)
        self.tap('address', self.device.origin)
        self.tap('connect')
        for role in ('email', 'password'):
            self.tap(role, LOGIN[role])
        self.tap('sign-in')


def launch(device):
    startup = Startup(device)
    try:
        startup.login()
    except ObservationUnavailable as failure:
        device.trace('probe-unresolved', phase=startup.phase, reason=error_code(failure))
        raise
    except Exception as failure:
        device.trace('startup-failed', phase=startup.phase, reason=error_code(failure))
        raise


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


def reverse_list():
    rows = [line.split() for line in adb('reverse', '--list').splitlines()]
    check(all(len(row) == 3 and all(re.fullmatch(r'tcp:[0-9]{1,5}', value) for value in row[-2:])
              for row in rows), 'unknown-reverse-mapping')
    return [['transport', *row[-2:]] for row in rows]


def remove_reverse(trace, port):
    endpoint = f'tcp:{port}'
    errors, mappings = [], None
    try:
        adb('reverse', '--remove', endpoint)
    except Exception as failure:
        errors.append('remove:' + type(failure).__name__)
    try:
        mappings = reverse_list()
        if any(len(row) >= 2 and row[-2] == endpoint for row in mappings):
            errors.append('endpoint-still-mapped')
    except Exception as failure:
        errors.append('list:' + type(failure).__name__)
    trace('reverse-removed', port=port, mappings=mappings, errors=errors)
    check(not errors, 'reverse-removal-not-proven:' + ','.join(errors))


@contextmanager
def journey(relay):
    endpoint = f'tcp:{relay.server_port}'
    adb('reverse', '--no-rebind', endpoint, endpoint)
    try:
        mappings = reverse_list()
        relay.trace('reverse', mappings=mappings, port=relay.server_port)
        check(any(row[-2:] == [endpoint, endpoint] for row in mappings), 'reverse-endpoint-not-observed')
        yield
    finally:
        primary = sys.exc_info()[1]
        failed = None
        try:
            adb('shell', 'am', 'force-stop', APP)
            relay.trace('force-stop', result='ok')
        except Exception as error:
            relay.trace('force-stop', result=error_code(error))
            failed = error
        try:
            remove_reverse(relay.trace, relay.server_port)
        except Exception as error:
            failed = failed or error
        if failed and primary is None:
            raise failed


def capture_failure(device):
    try:
        device.capture_page('probe-failure')
    except ObservationUnavailable as failure:
        device.trace('probe-unresolved', reason=error_code(failure))
    except Exception as failure:
        device.trace('failure-capture-error', errorType=type(failure).__name__)


def case(name, checkout, evidence):
    lang, kind = name.split('-')
    out = evidence / name
    trace = Trace(out)
    try:
        acquire('device-preflight')
        with backend(checkout, trace) as (api, root, model_gate):
            sid_seed, seed_title = api.seed(trace)
            with Relay(api.port, trace, kind) as relay:
                login = relay.login = LoginWindow(root, sid_seed, relay.origin, trace)
                expected = dict(**login.scope, case=name, owner=login.owner,
                                seed=dict(sid=sid_seed, title=seed_title, rid=trace.find('seed')[0]['rid']))
                relay.model_gate = model_gate
                device = Device(out, relay.origin, trace)
                with journey(relay):
                    launch(device)
                    try:
                        run_journey(name, lang, kind, api, root, model_gate, relay, device, trace, sid_seed, seed_title)
                    except ObservationUnavailable:
                        raise
                    except Exception:
                        capture_failure(device)
                        raise
                check(startup_proven(name, trace.events, (expected, {'account': login.account}), relay.origin),
                      'startup-not-proven')
    except ObservationUnavailable as failure:
        trace('probe-unresolved', reason=error_code(failure))
        raise
    except Exception as failure:
        trace('probe-failed', case=name, errorType=type(failure).__name__)
        raise


def device_case(name, checkout, trace, source, installed):
    import first_controls as controls

    lang, kind = name.split('-')
    try:
        trace('case-begin', name=name, batch=source['batch'])
        controls.idle(installed['serial'])
        with backend(checkout, trace) as (api, root, model_gate):
            sid, title = api.seed(trace)
            with Relay(api.port, trace, kind) as relay:
                window = relay.login = LoginWindow(root, sid, relay.origin, trace)
                seed = dict(sid=sid, title=title, rid=trace.find('seed')[0]['rid'])
                expected = dict(**window.scope, case=name, owner=window.owner, seed=seed)
                relay.model_gate = model_gate
                with journey(relay), controls.session(relay, seed, installed) as ui:
                    run_journey(name, lang, kind, api, root, model_gate, relay, ui, trace, sid, title)
        controls.idle(installed['serial'])
        trace('device-idle', serial=installed['serial'])
        return controls.HostRun(checkout, trace.out.parent, source, installed, (expected, {'account': window.account}),
                                trace.events, ui.channel)
    except Exception as failure:
        trace('probe-failed', case=name, reason=error_code(failure))
        return None


def device_run(checkout, evidence, selection, qa):
    import first_controls as controls
    from first_batch import Batch, lines
    from first_check import evaluate_selection

    check(selection == 'all', 'full-batch-required')
    batch = Batch(evidence, qa)
    check(set(controls.CASES) == set(batch.order), 'incomplete-case-coverage')

    def expired(*_):
        signal.signal(signal.SIGALRM, signal.SIG_DFL)
        signal.alarm(20)
        raise TimeoutError('device-stage-timeout')

    try:
        signal.signal(signal.SIGALRM, expired)
        signal.alarm(180)
        controls_dir = evidence.parent / 'first-controls'
        source = controls.build_proof(checkout, controls_dir, evidence, qa)
        batch.build(source)
        installed = controls.install(checkout, controls_dir, evidence, source)
        batch.add(evidence / 'installed.json', lines([installed]))
        for name in batch.order:
            signal.alarm(480)
            batch.begin(name)
            trace = Trace(evidence / name)
            live = device_case(name, checkout, trace, source, installed)
            result = evaluate_selection(evidence, name, qa, live)
            batch.finish(name, trace, result, PROCESS_SECRETS)
            print(name, result['cases'][name]['status'], flush=True)
            if result['status'] != 'pass':
                break
    except Exception as failure:
        batch.abort(error_code(failure))
    finally:
        signal.alarm(0)
    return 0 if batch.report['status'] == 'pass' else 1


def run_journey(name, lang, kind, api, root, model_gate, relay, device, trace, sid_seed, seed_title):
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
            created = trace.need('created', source='android', sid=sid)
            wait('create-response-resolved', lambda: create_return(trace.events, sid, created['xid']))
            device.resume_after_back()
            device.open_seed(seed_title)
            device.enter(OTHER)
            device.wait_draft(api, sid_seed, OTHER)
            device.snap('C-after-reopen-seed-draft')
            device.keyboard_back(OTHER)
            device.back_icon()
            device.open_seed(seed_title)
            device.snap('C-seed-draft-restored')
            inventory(root, api, trace, 'C-created-no-prompt')
        else:
            device.open_seed(seed_title)
            device.enter(OTHER)
            device.wait_draft(api, sid_seed, OTHER)
            device.snap('C-competing-chat-before-create-return')
            device.keyboard_back(OTHER)
            device.snap('C-competing-chat-ime-hidden')
            inventory(root, api, trace, 'C-seed-draft-held')
            created = trace.need('created', source='android', sid=sid)
            target_title = row_title(api, sid)
            relay.release()
            try:
                frame, event = device.late_create_page(sid, created['xid'], sid_seed, seed_title, target_title)
                device.reopen_after_create(frame, event, seed_title, lang)
            finally:
                inventory(root, api, trace, 'C-created-no-prompt')

    elif kind == 'D':
        device.click('New chat', '新对话')
        sid = trace.need('created', source='android')['sid']
        device.chat(row_title(api, sid))
        device.enter(FIRST)
        device.wait_draft(api, sid, FIRST)
        device.snap('D-unsent-first-letter')
        device.keyboard_back(FIRST)
        device.call('back-first')
        visible = device.draft_list(sid)
        inventory(root, api, trace, 'D-list-state')
        if visible:
            device.reopen_unsent(sid)
        device.open_seed(seed_title)
        device.enter(OTHER)
        device.wait_draft(api, sid_seed, OTHER)
        device.snap('D-existing-chat-new-draft')
        device.keyboard_back(OTHER)
        device.back_icon()
        device.open_seed(seed_title)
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
        trace.need('hold', channel='request', sid=sid, rid=event['rid'], xid=event['xid'])
        inventory(root, api, trace, 'I-request-held')
        device.snap('I-request-withheld-before-leave')
        device.click('Back', '返回', before_tap=lambda: trace('leave-touch-start', sid=sid, case=kind))
        trace('left-sending-chat', sid=sid, case=kind)
        device.open_seed(seed_title)
        device.enter(OTHER)
        device.wait_draft(api, sid_seed, OTHER)
        device.snap('I-next-chat-draft')
        device.keyboard_back(OTHER)
        device.back_icon()
        device.open_seed(seed_title)
        device.snap('I-seed-new-draft-restored')
        trace.need('closed', channel='request', sid=sid, rid=event['rid'], xid=event['xid'])
        inventory(root, api, trace, 'I-client-request-not-forwarded')

    elif kind in ('H', 'S'):
        device.click('New chat', '新对话')
        sid = trace.need('created', source='android')['sid']
        device.chat(row_title(api, sid))
        device.enter(FIRST)
        device.wait_draft(api, sid, FIRST)
        inventory(root, api, trace, kind + '-first-draft-saved')
        device.snap(kind + '-before-send')
        device.send()
        prompt = trace.need('prompt', source='android', sid=sid)
        check(prompt['plain'], kind + '-not-plain-ordinary-text')
        if kind == 'H':
            trace.need('hold', channel='http', sid=sid, rid=prompt['rid'])
            receipt = trace.need('receipt', sid=sid, rid=prompt['rid'], started=True)
            trace.need('hold', channel='sse', sid=sid, rid=prompt['rid'], xid=receipt['xid'])
            trace.need('model-computed', sid=sid, rid=prompt['rid'], text=digest(FIRST))
            inventory(root, api, trace, 'H-confirmations-held')
            device.snap('H-both-confirmations-withheld')
        else:
            try:
                wait('S-live-receipt-or-clear-unobserved', lambda: (
                    trace.find('hold', channel='http', sid=sid, rid=prompt['rid'])
                    and trace.find('wire', channel='sse', sid=sid, rid=prompt['rid'])
                    and trace.find('wire', channel='lifecycle', sid=sid, recordType='agent_start')
                    and trace.find('draft-ack', sid=sid, draft=digest(''), status=200)
                    and trace.find('wire', channel='draft', sid=sid, draft=digest(''))
                    and trace.find('model-computed', sid=sid, rid=prompt['rid'])), seconds=10)
                device.snap('S-running')
            finally:
                relay.release()
            trace.need('wire', channel='http', sid=sid, rid=prompt['rid'])
            release_model(root, trace, api, sid, prompt['rid'], model_gate)
            trace.need('wire', channel='lifecycle', sid=sid, recordType='agent_settled')
            device.observe_reply('S-in-place-reply')
        device.click('Back', '返回', before_tap=lambda: trace('leave-touch-start', sid=sid, case=kind))
        trace('left-sending-chat', sid=sid, case=kind)
        device.open_seed(seed_title)
        device.enter(OTHER)
        device.wait_draft(api, sid_seed, OTHER)
        if kind == 'H':
            leave, = trace.find('leave-touch-start', sid=sid, case=kind)
            for channel, xid in (('http', prompt['xid']), ('sse', receipt['xid'])):
                closed = trace.need('closed', channel=channel, sid=sid, rid=prompt['rid'], xid=xid)
                check(closed['reason'] in ('client-eof', 'socket-error') and leave['seq'] < closed['seq']
                      and not trace.find('wire', channel=channel) and not trace.find('resume', channel=channel),
                      'H-confirmation-disconnect-unproven')
            release_model(root, trace, api, sid, prompt['rid'], model_gate)
            relay.release()
            check(not trace.find('wire', channel='http', sid=sid, rid=prompt['rid'])
                  and not trace.find('wire', channel='sse', sid=sid, rid=prompt['rid']), 'H-confirmation-reached-device-wire')
        device.snap(kind + '-other-chat-new-draft')
        device.keyboard_back(OTHER)
        device.back_icon()
        device.open_seed(seed_title)
        device.snap(kind + '-other-chat-draft-restored')
        title = row_title(api, sid)
        device.back_icon()
        try:
            if kind == 'H':
                device.reopen_reply(title, 'H-return-to-submitted-chat')
                device.back_icon()
                device.reopen_reply(title, 'H-second-return')
                inventory(root, api, trace, 'H-before-replacement')
                device.replace_first_draft()
                device.wait_draft(api, sid, FRESH)
                device.snap('H-new-draft-after-return')
                device.keyboard_back(FRESH)
                device.back_icon()
                device.reopen_reply(title, 'H-new-draft-after-reopen')
            else:
                device.reopen_reply(title, 'S-normal-reply')
        finally:
            inventory(root, api, trace, 'H-service-accepted-and-once' if kind == 'H' else 'S-one-normal-run')

    trace('case-finished', name=name)


def smoke(checkout, evidence):
    with backend(checkout, trace := Trace(evidence / 'smoke')) as (api, root, model_gate):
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
        target = api.read(SESSIONS, {'project': 'app'}, 201)['session']['id']
        trace('host-created', sid=target)

        def pre_prompt(stage, status, draft=''):
            sample = inventory(root, api, trace, stage)
            proof = json.loads((trace.out / sample['filename']).read_text())
            observed = proof['records'][target]
            check(observed['sessionFile']['status'] == status and observed['sessionEntries'] == []
                  and observed['db']['prompted'] == 0 and observed['db']['draftHash'] == digest(draft)
                  and observed['api']['draftHash'] == digest(draft) and not observed['api']['receipts']
                  and not observed['api']['running'] and not observed['api']['messages']
                  and len(proof['calls']) == 1, 'smoke-pre-prompt-inventory:' + stage)
            if status == 'allocated-not-written':
                file = root / 'pi' / observed['sessionFile']['path']
                check(not file.exists() and file.parent.is_dir(), 'smoke-first-file-already-exists')
            if draft:
                check(proof['nextCursor'] is None and any(row['id'] == sid for row in proof['listed']),
                      'smoke-unsent-list')
                print('Observed complete API page; target listed:', any(row['id'] == target for row in proof['listed']))
            print(f'PASS real host inventory {stage}: {status}; empty transcript and one seed-only model call')
            return observed

        pre_prompt('created-no-prompt', 'unallocated')
        pre_prompt('opened-no-prompt', 'allocated-not-written')
        api.read(f'{SESSIONS}/{target}/draft', {'draft': FIRST}, method='PUT')
        pre_prompt('unsent-draft', 'allocated-not-written', FIRST)
        with Relay(api.port, trace, 'I') as relay:
            control = Api(relay.server_port, api.secrets)
            control.jar = api.jar
            rid = str(uuid4())
            with closing(control.open(f'{SESSIONS}/{target}/prompt', {'requestId': rid, 'text': FIRST})):
                held = trace.need('hold', channel='request', sid=target, rid=rid)
                pre_prompt('request-held', 'allocated-not-written', FIRST)
            closed = trace.need('closed', channel='request', sid=target, rid=rid, xid=held['xid'])
            check(closed['reason'] == 'client-eof' and not trace.find('forward', sid=target, rid=rid),
                  'smoke-withheld-client-boundary')
            pre_prompt('request-not-forwarded', 'allocated-not-written', FIRST)
        interrupted_rid, rid = rid, str(uuid4())
        model_gate.target, model_gate.identity = digest(FIRST), dict(sid=target, rid=rid)
        model_gate.release()
        check(api.read(f'{SESSIONS}/{target}/prompt', {'requestId': rid, 'text': FIRST})['disposition'] == 'started',
              'smoke-acceptance')
        wait('smoke-accepted-settled', lambda: settled(api.view(target), rid))
        sample = inventory(root, api, trace, 'accepted-request')
        proof = json.loads((trace.out / sample['filename']).read_text())
        record = proof['records'][target]
        expected = {'requestId': rid, 'disposition': 'started'}
        receipts = [e['data'] for e in record['sessionEntries'] if e.get('customType') == 'bangent_prompt']
        calls = [call for call in proof['calls'] if call[1:] == ['fake-1', 'user', digest(FIRST)]]
        computed = trace.need('model-computed', rid=rid, sid=target, text=digest(FIRST))
        check(record['sessionFile']['status'] == 'written' and record['db']['prompted'] == 1 and receipts == [expected]
              and record['api']['receipts'] == [rid] and interrupted_rid != rid and len(calls) == 1
              and len(proof['calls']) == 2 and computed['replyId'] == f'fake-reply-{calls[0][0]}',
              'smoke-accepted-pi-file-receipt-and-provider')
        trace('host-accepted-checked', sid=target, rid=rid, interruptedRid=interrupted_rid)
        print('PASS accepted request on the same real Pi: written file, original rid, Pi receipt and one model execution')
    from first_batch import Bundle
    Bundle(evidence).smoke(trace, PROCESS_SECRETS)
    print('Verified isolated real API + Pi + built-in fake provider; no Android UI claimed.')


def main():
    def interrupted(*_):
        raise RuntimeError('qa-interrupted')

    signal.signal(signal.SIGTERM, interrupted)
    mode, *args = sys.argv[1:]
    if mode == 'device':
        raise SystemExit(device_run(Path(args[0]), Path(args[1]), *args[2:]))
    elif mode == 'smoke':
        smoke(Path(args[0]), Path(args[1]))
    elif mode == 'host-check':
        from first_host_test import (device_click_test, diagnostics_test, gate_test, handler_join_test,
                                     page_and_failure_test, relay_test, session_file_test, startup_test)
        check(ReadingQa is not None and callable(adb) and callable(until), 'reading-qa-entry-unavailable')
        startup_test()
        device_click_test()
        page_and_failure_test()
        session_file_test()
        gate_test()
        relay_test()
        handler_join_test()
        diagnostics_test()
    elif mode == 'self-test':
        from first_check import self_test
        self_test()
    else:
        raise RuntimeError('unsupported-device-path')


if __name__ == '__main__':
    try:
        main()
    except Exception as failure:
        if re.fullmatch(r'(en|zh)-(S|H|C|CB|D|I)|install|device', sys.argv[1]):
            # adb exceptions may quote the input command, a UI node or an arbitrary system response.
            frames = [f'{Path(t.filename).name}:{t.lineno}' for t in traceback.extract_tb(failure.__traceback__)
                      if Path(t.filename).name in ('first_wire.py', 'reading-qa.py', 'first_diagnostics.py')]
            print('Device probe:', error_code(failure), *frames, file=sys.stderr)
        else:
            print(redact(traceback.format_exc(), PROCESS_SECRETS), file=sys.stderr, end='')
        raise SystemExit(1) from None
