"""Tag CI: push once, then verify and prepare the Web release on a fresh runner."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

REPO = 'markbang/bangent'
SERVICES = ('sandbox', 'server', 'agent')
BASELINE = 'v0.13.2'
DIGEST = r'sha256:[0-9a-f]{64}'
MANIFESTS = ('application/vnd.docker.distribution.manifest.v2+json', 'application/vnd.oci.image.manifest.v1+json')
CONFIGS = ('application/vnd.docker.container.image.v1+json', 'application/vnd.oci.image.config.v1+json')
LAYERS = ('application/vnd.docker.image.rootfs.diff.tar.gzip', 'application/vnd.oci.image.layer.v1.tar+gzip')


def require(ok, message):
    if not ok:
        raise SystemExit('STOP: ' + message)


def run(*args, **kwargs):
    result = subprocess.run(args, capture_output=True, **kwargs)
    require(not result.returncode, f'{args[0]} {args[1]} failed ({result.returncode})')
    return result.stdout


def digest(data):
    return 'sha256:' + hashlib.sha256(data).hexdigest()


def image(service):
    return f'ghcr.io/{REPO}-{service}'


def candidate(version, sha):
    require(re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', version) and version != 'v0.14.0', 'invalid or aborted version')
    require(re.fullmatch('[0-9a-f]{40}', sha), 'expected the full approved SHA')


def push(version, sha):
    candidate(version, sha)
    images = {}
    for service in SERVICES:
        ref = f'{image(service)}:{version}'
        print(service, 'inspect build ID', flush=True)
        config = run('docker', 'image', 'inspect', '--format={{.Id}}', ref).decode().strip()
        require(re.fullmatch(DIGEST, config), f'{service} missing build ID')
        print(f'{service} push {version} config={config}', flush=True)
        result = subprocess.run(['docker', 'push', ref], stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        output = result.stdout.decode(errors='replace')
        # Only known progress and receipt fields may leave the client.
        for line in output.splitlines():
            if re.fullmatch(r'[0-9a-f]{12}: (Preparing|Waiting|Pushed|Layer already exists)', line):
                print(service, line)
        roots = re.findall(rf'^{re.escape(version)}: digest: ({DIGEST}) size: [0-9]+$', output, re.M)
        print(f'{service} push exit={result.returncode} manifests={roots}')
        if result.returncode:
            for ref in re.findall(rf'\b(?:blob|layer|digest)[ =:]+({DIGEST})\b', output):
                print(service, 'client-reported digest', ref)
            marker = re.search(r'unknown blob|denied|unauthorized|timeout|unexpected status: [0-9]{3}', output, re.I)
            raise SystemExit(f'STOP: {service} push; client reported: {marker[0] if marker else "unclassified error"}')
        require(len(roots) == 1, f'{service} expected one push receipt')
        images[service] = {'manifest': roots[0], 'config': config}
    return {'version': version, 'revision': sha, 'images': images}


class BlobRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urlsplit(newurl)
        require(target.scheme == 'https' and target.netloc.endswith('.githubusercontent.com'), 'unexpected redirect')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def get(path, token=None):
    request = Request('https://ghcr.io/' + path)
    if token:
        request.add_unredirected_header('Authorization', 'Bearer ' + token)
    if '/manifests/' in path:
        request.add_header('Accept', ', '.join(MANIFESTS))
    try:
        with build_opener(ProxyHandler({}), BlobRedirect()).open(request, timeout=90) as response:
            require(response.status == 200, 'expected HTTP 200')
            return response.read(), response.headers.get_all('Docker-Content-Digest', [])
    except HTTPError as error:
        raise SystemExit(f'STOP: anonymous GET HTTP {error.code}') from None
    except Exception:
        raise SystemExit('STOP: anonymous GET failed') from None


def readback(receipt, version, sha):
    candidate(version, sha)
    require((receipt['version'], receipt['revision']) == (version, sha), 'wrong CI version or revision')
    images = receipt['images']
    require(set(images) == set(SERVICES), 'incomplete image set')
    for service in SERVICES:
        expected = images[service]
        repo = f'{REPO}-{service}'
        print(service, 'anonymous manifest', version, flush=True)
        token = json.loads(get(f'token?scope=repository:{repo}:pull')[0])['token']
        require(isinstance(token, str) and token, 'anonymous pull unavailable')
        data, headers = get(f'v2/{repo}/manifests/{version}', token)
        require(headers == [digest(data)] == [expected['manifest']], 'manifest != push receipt')
        manifest = json.loads(data)
        require(manifest['schemaVersion'] == 2 and manifest['mediaType'] in MANIFESTS, 'expected single image')
        print(service, 'manifest', digest(data))
        verify_blobs(repo, token, manifest, expected['config'], sha)


def verify_blobs(repo, token, manifest, config_id, sha):
    def blob(desc, types):
        ref = desc['digest']
        require(desc['mediaType'] in types and re.fullmatch(DIGEST, ref), 'invalid blob descriptor')
        print(repo, 'GET', ref, flush=True)
        data = get(f'v2/{repo}/blobs/{ref}', token)[0]
        require(len(data) == desc['size'] and digest(data) == ref, 'blob size or digest')
        return data

    require(manifest['config']['digest'] == config_id, 'config != build ID')
    config = json.loads(blob(manifest['config'], CONFIGS))
    require((config['os'], config['architecture']) == ('linux', 'amd64'), 'wrong platform')
    labels = config['config']['Labels']
    require(labels['org.opencontainers.image.source'] == 'https://github.com/' + REPO, 'wrong source')
    require(labels['org.opencontainers.image.revision'] == sha, 'wrong revision')
    layers, ids = manifest['layers'], config['rootfs']['diff_ids']
    require(config['rootfs']['type'] == 'layers' and layers and len(layers) == len(ids), 'incomplete layer set')
    for desc, diff_id in zip(layers, ids):
        raw = hashlib.sha256()
        with gzip.GzipFile(fileobj=io.BytesIO(blob(desc, LAYERS))) as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                raw.update(chunk)
        require('sha256:' + raw.hexdigest() == diff_id, 'layer DiffID mismatch')
    print(repo, len(layers), 'layers verified')


def bundle(receipt, compose, env):
    # Missing/empty version selects the immutable root; an explicit tag still selects all three.
    for service, entry in receipt['images'].items():
        default = image(service) + ':${BANGENT_VERSION:-' + BASELINE + '}'
        pinned = image(service) + '${BANGENT_VERSION:+:}${BANGENT_VERSION:-@' + entry['manifest'] + '}'
        require(compose.count(default) == 1, 'unexpected Compose default')
        compose = compose.replace(default, pinned)
    line = 'BANGENT_VERSION=' + BASELINE + '\n'
    require(env.count(line) == 1, 'unexpected env default')
    env = env.replace(line, '# Web ' + receipt['version'] + ' (digest lock / 摘要锁定)\nBANGENT_VERSION=\n')
    return {'docker-compose.yml': compose.encode(), 'env.example': env.encode(),
            'images.json': (json.dumps(receipt, indent=2, sort_keys=True) + '\n').encode()}


def prepare(receipt, directory):
    here = Path(__file__).parent
    assets = bundle(receipt, (here / 'docker-compose.yml').read_text(), (here / '.env.example').read_text())
    directory.mkdir(mode=0o700)
    for name, data in assets.items():
        (directory / name).write_bytes(data)
    env = assets['env.example'].decode().replace('BANGENT_PROVIDER=pi', 'BANGENT_PROVIDER=fake')
    for key in ('BANGENT_AGENT_TOKEN=', 'BANGENT_SANDBOX_TOKEN='):
        env = env.replace(key + '\n', key + secrets.token_hex(32) + '\n')
    (directory / '.env').write_text(env)
    require('BANGENT_VERSION' not in os.environ, 'unexpected version override')
    for override in ({}, {'BANGENT_VERSION': BASELINE}):
        data = run('docker', 'compose', 'config', '--format', 'json', cwd=directory, env=os.environ | override)
        actual = {s: c['image'] for s, c in json.loads(data)['services'].items()}
        expected = {s: image(s) + (':' + BASELINE if override else '@' + e['manifest'])
                    for s, e in receipt['images'].items()}
        require(actual == expected, 'rendered images differ from release or explicit version')


def main():
    env = os.environ
    if sys.argv[1:] == ['validate']:
        images = {s: {'manifest': digest(s.encode())} for s in SERVICES}
        prepare({'version': 'fixture', 'images': images}, Path(env['RUNNER_TEMP']) / 'release-fixture')
        return
    require(env['GITHUB_EVENT_NAME'] == 'push' and env['GITHUB_REF_TYPE'] == 'tag'
            and env['GITHUB_REPOSITORY'] == REPO and env['GITHUB_RUN_ATTEMPT'] == '1', 'not a first tag push')
    version, sha = env['GITHUB_REF_NAME'], env['GITHUB_SHA']
    if sys.argv[1:] == ['push']:
        receipt = push(version, sha)
        with open(env['GITHUB_OUTPUT'], 'a') as output:
            print('receipt=' + json.dumps(receipt), file=output)
    elif sys.argv[1:] == ['verify']:
        receipt = json.loads(env['RECEIPT'])
        readback(receipt, version, sha)
        directory = Path(env['RUNNER_TEMP']) / 'web-release'
        prepare(receipt, directory)
        run('docker', 'compose', 'pull', cwd=directory)
    else:
        raise SystemExit('expected validate, push or verify')


if __name__ == '__main__':
    main()
