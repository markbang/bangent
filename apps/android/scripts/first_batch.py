"""Export only projections owned by this invocation, never a directory supplied to the validator."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile

from first_check import FIRST, matches, read_source, selected_cases, single, source_manifest
from first_diagnostics import redact


def require(ok):
    if not ok:
        raise RuntimeError('batch-evidence-unproven')


def encoded(value):
    return (json.dumps(value, indent=2) + '\n').encode()


def lines(rows):
    return b''.join((json.dumps(row) + '\n').encode() for row in rows)


class Bundle:
    def __init__(self, out):
        self.out = out
        self.files = {}
        self.archive = out / 'verified.zip'
        require(not self.archive.exists() and not (out / 'verdict.json').exists())

    def add(self, path, raw):
        name = str(path.relative_to(self.out))
        require(name not in self.files and not path.is_symlink() and path.read_bytes() == raw)
        self.files[name] = raw

    def source(self, path, fields):
        values = read_source(path)
        require(values == fields)
        self.add(path, ''.join(f'{k}\t{v}\n' for k, v in values.items()).encode())

    def smoke(self, trace, secrets):
        source = read_source(self.out / 'source.tsv')
        expected = source_manifest(source['qa'])
        require(source.keys() == expected.keys() | {'verified-pristine', 'bun', 'pi-sdk', 'archive-sha256'}
                and expected.items() <= source.items() and source['verified-pristine'] == 'true'
                and re.fullmatch('[0-9a-f]{64}', source['archive-sha256']) and source['pi-sdk'] == '1.7.0'
                and re.fullmatch(r'1\.4\.5\+[0-9a-f]+', source['bun']))
        self.source(self.out / 'source.tsv', source)
        self.observations(trace, secrets)
        self.checkpoint(dict(qaSha=source['qa'], selection='smoke', status='pass'))

    def observations(self, trace, secrets):
        # Never copy a path from a directory listing, a device reply, or a serialized verdict.
        rows = trace.events
        raw = lines(rows)
        for r in matches(rows, 'request'):
            require(re.fullmatch(r'/api/(health|auth/state|auth/login|settings(/extensions)?|projects|sessions'
                                 r'(/[a-f0-9-]{36}(/(events|stats|draft|prompt))?)?)', r['path']))
            require(r['method'] in ('POST', 'GET', 'PUT') and r['host'] == '127.0.0.1:' + str(r['localPort'])
                    and r['origin'] == 'http://' + r['host'])
        require(redact(raw.decode(), secrets).encode() == raw)
        self.add(trace.out / 'timeline.jsonl', raw)
        if trace.channel:
            # Channel records only validated responses. Login commands/payloads are never responses.
            acknowledged = {e['index'] for e in matches(rows, 'control-end')}
            packets = [p for p in trace.channel.packets if not p['seq'] or p['seq'] in acknowledged]
            data = lines(packets)
            path = trace.out / 'controls.jsonl'
            with path.open('xb') as stream:
                stream.write(data)
            self.add(path, data)
        for name, data in trace.artifacts.items():
            if name != 'owner-issuance.json':
                item = single(rows, 'inventory', filename=name, sha256=sha256(data).hexdigest())
                require(item and re.fullmatch(r'inventory-[A-Za-z0-9-]+\.json', name))
                inventory = json.loads(data)
                titles = [r['title'] for r in inventory['listed']]
                titles.extend(r['api']['title'] for r in inventory['records'].values() if 'api' in r)
                require(all(title in (FIRST, 'Untitled', single(rows, 'seed')['title']) for title in titles))
            require(redact(data.decode(), secrets).encode() == data)
            self.add(trace.out / name, data)

    def checkpoint(self, report):
        report['runId'] = os.environ.get('GITHUB_RUN_ID', 'local')
        report['sha256'] = {k: sha256(v).hexdigest() for k, v in self.files.items()}
        verdict = encoded(report)
        pending = self.archive.with_suffix('.pending')
        with ZipFile(pending, 'x', compression=ZIP_DEFLATED) as bundle:
            for name, raw in self.files.items():
                bundle.writestr(name, raw)
            bundle.writestr('verdict.json', verdict)
        pending.replace(self.archive)
        (self.out / 'verdict.json').write_bytes(verdict)
        (self.out.parent / 'first-seal').write_text(sha256(self.archive.read_bytes()).hexdigest())


def finalize():
    """Validate and publish the sealed checkpoint only; never infer a pass from its contents."""
    root = Path(os.environ['RUNNER_TEMP'])
    publish = root / 'first-publish'
    publish.mkdir(mode=0o700)
    stage = os.environ['FAILED_STAGE']
    selection = os.environ['SELECTION']
    stage_result = dict(runId=os.environ['GITHUB_RUN_ID'], qaSha=os.environ['GITHUB_SHA'], selection=selection,
                        status='fail', workflowFailedStage=stage or None)
    try:
        if stage and stage not in ('smoke', 'emulator-runner'):
            return 1
        data = (root / 'first-proof/verified.zip').read_bytes()
        seal = sha256(data).hexdigest()
        require(seal == (root / 'first-seal').read_text())
        from io import BytesIO
        with ZipFile(BytesIO(data)) as archive:
            verdict = json.loads(archive.read('verdict.json'))
            require(all(verdict[k] == stage_result[k] for k in ('runId', 'qaSha', 'selection')))
            require(len(archive.namelist()) == len(verdict['sha256']) + 1)
            for name, checksum in verdict['sha256'].items():
                require(sha256(archive.read(name)).hexdigest() == checksum)
        (publish / 'verified.zip').write_bytes(data)
        stage_result.update(archiveSha256=seal, checkpoint=verdict['status'])
        if stage or verdict['status'] != 'pass':
            return 1
        if selection == 'all':
            require(list(verdict['cases']) == selected_cases('all') and not verdict['active'] and not verdict['notRun']
                    and not verdict['probeFailures'] and not verdict['productRed']
                    and all(row['status'] == 'pass' for row in verdict['cases'].values()))
        stage_result['status'] = 'pass'
        return 0
    except Exception:
        stage_result['probeFailure'] = 'unverified-checkpoint'
        return 1
    finally:
        (publish / 'stage.json').write_bytes(encoded(stage_result))


class Batch(Bundle):
    def __init__(self, out, qa):
        super().__init__(out)
        self.order = selected_cases('all')
        require(len(set(self.order)) == len(self.order) == 12)
        require({p.name for p in out.iterdir()} <= {'source.tsv', 'diagnostics'})
        self.report = dict(qaSha=qa, selection='all', order=self.order, cases={}, notRun=self.order.copy(),
                           active=None, status='incomplete', probeFailures=[], productRed=[])
        self.identities = set()
        self.checkpoint(self.report)

    def build(self, source):
        self.source(self.out / 'source.tsv', source)
        build = self.out.parent / 'first-controls/controls.tsv'
        expected = {k: v for k, v in source.items() if k not in ('archive-sha256', 'verified-pristine', 'bun', 'pi-sdk')}
        require(read_source(build) == expected)
        (self.out / 'controls.tsv').write_bytes(build.read_bytes())
        self.source(self.out / 'controls.tsv', expected)
        self.report['batch'] = source['batch']
        self.checkpoint(self.report)

    def begin(self, name):
        r = self.report
        require(r['status'] == 'incomplete' and not r['active'] and name == r['notRun'][0])
        r['active'] = r['notRun'].pop(0)
        self.checkpoint(r)

    def finish(self, name, trace, result, secrets):
        report = self.report
        require(report['active'] == name and name not in report['cases'])
        report['cases'][name] = result['cases'][name]
        report['probeFailures'].extend(result['probeFailures'])
        report['productRed'].extend(result['productRed'])
        self.observations(trace, secrets)
        if result['status'] == 'pass':
            backend = single(trace.events, 'backend')
            seed, target = (single(trace.events, kind)['sid'] for kind in ('seed', 'created'))
            ids = {seed, target, backend['attempt'], backend['service'], trace.channel.pid}
            require(len(ids) == 5 and ids.isdisjoint(self.identities))
            self.identities.update(ids)
        else:
            report['status'] = 'fail'
        report['active'] = None
        if not report['notRun'] and report['status'] != 'fail':
            require(list(report['cases']) == self.order and not report['probeFailures'] and not report['productRed']
                    and len(self.identities) == 60 and all(c['status'] == 'pass' for c in report['cases'].values()))
            require(all((self.out / name).read_bytes() == raw for name, raw in self.files.items()))
            report['status'] = 'pass'
        self.checkpoint(report)

    def abort(self, reason):
        r = self.report
        r['status'] = 'fail'
        r['probeFailures'].append((r['active'] or 'batch') + ':' + reason)
        if r['active'] and r['active'] not in r['cases']:
            r['cases'][r['active']] = dict(status='probe-failure', probeFailures=[reason], productRed=[])
        self.checkpoint(r)


if __name__ == '__main__':
    raise SystemExit(finalize())
