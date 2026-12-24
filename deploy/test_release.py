"""Offline registry, Docker and gh boundaries; no network, credentials or daemon."""
from contextlib import redirect_stdout
import gzip
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import release
import review

VERSION, SHA = 'v1.2.3', 'a' * 40
NOTES = b'approved notes'
HERE = Path(__file__).parent


def render(compose, version):
    images = {}
    for expr, service in re.findall(r'    image: (ghcr.io/markbang/bangent-(\w+)\S*)', compose):
        ref = expr.replace('${BANGENT_VERSION:+:}', ':' if version else '')
        images[service] = {'image': re.sub(r'\$\{BANGENT_VERSION:-([^}]+)\}', lambda m: version or m[1], ref)}
    return images


class Gate(unittest.TestCase):
    def setUp(self):
        self.log = io.StringIO()
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.services = list(release.SERVICES)
        self.registry, self.images, self.pushes, self.reads = {}, {}, [], []
        self.fail_push, self.published, self.bad_asset, self.attempt = None, False, False, 1
        self.jobs = ['check', 'image-check', 'images', 'readback']
        env = dict(GITHUB_REPOSITORY=release.REPO, GITHUB_EVENT_NAME='push', GITHUB_REF_TYPE='tag',
                   GITHUB_RUN_ATTEMPT='1', GITHUB_REF_NAME=VERSION, GITHUB_SHA=SHA,
                   GITHUB_OUTPUT=str(self.root / 'output'), RUNNER_TEMP=temp.name)
        for ctx in (patch.dict(os.environ, env, clear=True), redirect_stdout(self.log),
                    patch.object(release, 'get', self.get), patch.object(subprocess, 'run', self.command)):
            ctx.__enter__()
            self.addCleanup(ctx.__exit__, None, None, None)
        for service in self.services:
            self.seed(service)

    def seed(self, service, revision=SHA, wrong_diff=False):
        repo = release.REPO + '-' + service
        self.registry['token?scope=repository:' + repo + ':pull'] = json.dumps({'token': repo}).encode()
        base = 'v2/' + repo + '/'

        def blob(data, kind):
            ref = release.digest(data)
            self.registry[base + 'blobs/' + ref] = data
            return dict(size=len(data), mediaType=kind, digest=ref)

        layers = [b'shared', service.encode()]
        ids = [release.digest(data) for data in layers]
        if wrong_diff:
            ids.reverse()
        config = dict(os='linux', architecture='amd64', rootfs=dict(type='layers', diff_ids=ids),
                      config={'Labels': {'org.opencontainers.image.revision': revision,
                                         'org.opencontainers.image.source': 'https://github.com/' + release.REPO}})
        desc = blob(json.dumps(config).encode(), release.CONFIGS[0])
        manifest = json.dumps(dict(schemaVersion=2, mediaType=release.MANIFESTS[0], config=desc,
                                   layers=[blob(gzip.compress(data, mtime=0), release.LAYERS[0]) for data in layers])).encode()
        self.registry[base + 'manifests/' + VERSION] = manifest
        self.images[service] = (desc['digest'], release.digest(manifest))

    def get(self, path, token=None):
        self.reads.append(path)
        if path.startswith('v2/'):
            self.assertTrue(path.startswith('v2/' + token + '/'))
        if path not in self.registry:
            raise SystemExit('missing ' + path)
        data = self.registry[path]
        return data, [release.digest(data)]

    def docker(self, args, cwd=None, env=None):
        if args[1] == 'compose':
            if args[2] == 'pull':
                self.pulled = self.rendered
                return b''
            self.assertEqual(args[2:], ('config', '--format', 'json'))
            actual = render((cwd / 'docker-compose.yml').read_text(), env.get('BANGENT_VERSION'))
            if 'BANGENT_VERSION' not in env:
                self.rendered = actual
            return json.dumps(dict(services=actual)).encode()
        service, = [s for s in self.services if args[-1] == release.image(s) + ':' + VERSION]
        config, root = self.images[service]
        if args[1] == 'image':
            return config.encode()
        self.assertEqual(args[1], 'push')
        self.pushes.append(service)
        if service == self.fail_push:
            return b'abcdef123456: Pushed\nunknown blob\nCookie: PRIVATE\n?signature=PRIVATE\n'
        return f'{VERSION}: digest: {root} size: 123\n'.encode()

    def gh(self, args):
        if args[1] == 'run':
            for name, data in self.assets.items():
                (Path(args[-1]) / name).write_bytes(data)
            return b''
        if args[2] == '-H':
            return b'wrong' if self.bad_asset else list(self.assets.values())[int(args[-1].split('/')[-1])]
        path = args[2].removeprefix('repos/' + release.REPO + '/')
        if path.startswith('actions/workflows/'):
            branch = 'main' if 'branch=main' in path else VERSION
            ci = dict(id=5, event='push', head_branch=branch, head_sha=SHA, run_attempt=self.attempt,
                      status='completed', conclusion='success')
            return dict(total_count=1, workflow_runs=[ci])
        if path.startswith('actions/runs/'):
            return {'jobs': [dict(name=name, conclusion='success') for name in self.jobs]}
        if path.startswith('git/ref/'):
            return dict(object=dict(type='commit', sha=SHA))
        if path == 'releases/latest':
            return dict(id=7 if self.published else 6)
        if path == 'releases':
            return [[dict(id=7, tag_name=VERSION)]]
        self.assertEqual(path, 'releases/7')
        if 'PATCH' in args:
            self.assertFalse(self.published)
            self.published = True
        return dict(id=7, draft=not self.published, prerelease=False, name='Bangent ' + VERSION, tag_name=VERSION,
                    body=NOTES.decode(), target_commitish=SHA, assets=[dict(id=i, name=name, digest=release.digest(data),
                    size=len(data), state='uploaded') for i, (name, data) in enumerate(self.assets.items())])

    def command(self, args, **kwargs):
        if args[0] == 'docker':
            data = self.docker(args, kwargs.get('cwd'), kwargs.get('env'))
        elif args[0] == 'git':
            data = SHA.encode() if args[1] == 'rev-parse' else (HERE / args[2].split('/')[-1]).read_bytes()
        else:
            self.assertEqual(args[0], 'gh')
            data = self.gh(args)
        code = int(args[1] == 'push' and self.fail_push is not None and self.pushes[-1] == self.fail_push)
        return subprocess.CompletedProcess(args, code, data if isinstance(data, bytes) else json.dumps(data).encode())

    def tag_ci(self):
        with patch('sys.argv', ['release.py', 'push']):
            release.main()
        os.environ['RECEIPT'] = (self.root / 'output').read_text().removeprefix('receipt=')
        with patch('sys.argv', ['release.py', 'verify']):
            release.main()
        self.assets = {p.name: p.read_bytes() for p in (self.root / 'web-release').iterdir() if p.name != '.env'}

    def test_version_only_then_separate_approval(self):
        self.tag_ci()
        self.assertEqual(self.pushes, self.services)
        self.assertEqual(len(self.reads), 15)  # token, manifest, config and two layers, even for shared content
        for service, (_, root) in self.images.items():
            self.assertEqual(self.pulled[service]['image'], release.image(service) + '@' + root)
        self.assertIn(b'\nBANGENT_VERSION=\n', self.assets['env.example'])
        review.review(VERSION, SHA, 7, NOTES)
        self.assertFalse(self.published)
        fingerprint = self.log.getvalue().split('Review fingerprint: ')[1].strip()
        with self.assertRaisesRegex(SystemExit, 'manual approval'):
            review.review(VERSION, SHA, 7, NOTES, 'not approved')
        self.assertFalse(self.published)
        with patch.dict(os.environ, {'CI': 'true'}), self.assertRaisesRegex(SystemExit, 'manual approval'):
            review.review(VERSION, SHA, 7, NOTES, fingerprint)
        self.assertFalse(self.published)
        review.review(VERSION, SHA, 7, NOTES, fingerprint)
        self.assertTrue(self.published)

    def test_pr_fixture_only_renders(self):
        with patch('sys.argv', ['release.py', 'validate']):
            release.main()
        self.assertEqual(set(self.rendered), set(self.services))
        self.assertFalse(self.pushes or self.reads or hasattr(self, 'pulled'))

    def test_manifest_and_build_receipt_must_match(self):
        for field in ('manifest', 'config'):
            receipt = release.push(VERSION, SHA)
            receipt['images']['agent'][field] = release.digest(b'other')
            with self.assertRaisesRegex(SystemExit, field + ' !='):
                release.readback(receipt, VERSION, SHA)

    def test_explicit_old_version_and_checkout_defaults(self):
        self.tag_ci()
        self.assertIn('\nBANGENT_VERSION=v0.13.2\n', (HERE / '.env.example').read_text())
        source = (HERE / 'docker-compose.yml').read_text()
        for compose, value, expected in [(source, '', 'v0.13.2'), (source, 'v0.12.1', 'v0.12.1'),
                                         (self.assets['docker-compose.yml'].decode(), 'v0.12.1', 'v0.12.1')]:
            self.assertEqual(render(compose, value), {s: {'image': release.image(s) + ':' + expected} for s in self.services})

    def test_push_fails_once_and_redacts(self):
        for index, self.fail_push in enumerate(self.services):
            self.pushes.clear()
            with self.assertRaisesRegex(SystemExit, self.fail_push + ' push; client reported: unknown blob'):
                self.tag_ci()
            self.assertEqual(self.pushes, self.services[:index+1])
            self.assertFalse((self.root / 'output').exists())
        self.assertNotIn('PRIVATE', self.log.getvalue())

    def test_third_manifest_missing(self):
        del self.registry[f'v2/{release.REPO}-agent/manifests/{VERSION}']
        with self.assertRaisesRegex(SystemExit, 'missing .*agent/manifests'):
            self.tag_ci()

    def test_mixed_revision_with_valid_receipt(self):
        self.seed('agent', 'b' * 40)
        with self.assertRaisesRegex(SystemExit, 'wrong revision'):
            self.tag_ci()

    def test_layer_unreadable_during_final_review(self):
        self.tag_ci()
        del self.registry[self.reads[-1]]
        with self.assertRaisesRegex(SystemExit, 'missing .*agent/blobs'):
            review.review(VERSION, SHA, 7, NOTES, 'stale')
        self.assertFalse(self.published)

    def test_layer_corruption(self):
        self.registry[next(k for k in self.registry if '/blobs/' in k and self.registry[k].startswith(b'\x1f\x8b'))] = b'x'
        with self.assertRaisesRegex(SystemExit, 'blob size or digest'):
            self.tag_ci()

    def test_wrong_diff_id(self):
        self.seed('server', wrong_diff=True)
        with self.assertRaisesRegex(SystemExit, 'DiffID'):
            self.tag_ci()

    def test_draft_download_differs(self):
        self.tag_ci()
        self.bad_asset = True
        with self.assertRaisesRegex(SystemExit, 'download mismatch'):
            review.review(VERSION, SHA, 7, NOTES, 'stale')
        self.assertFalse(self.published)

    def test_no_rerun_or_skipped_smoke(self):
        self.attempt = 2
        with self.assertRaisesRegex(SystemExit, 'first-attempt'):
            review.review(VERSION, SHA, 7, NOTES)
        self.attempt = 1
        self.jobs.remove('readback')
        with self.assertRaisesRegex(SystemExit, 'missing required jobs'):
            review.review(VERSION, SHA, 7, NOTES)
        for version in ('latest', 'v0.14.0'):
            with self.assertRaisesRegex(SystemExit, 'invalid or aborted version'):
                release.push(version, SHA)
        os.environ['GITHUB_RUN_ATTEMPT'] = '2'
        with self.assertRaisesRegex(SystemExit, 'first tag push'):
            self.tag_ci()
        self.assertFalse(self.pushes or self.published)
