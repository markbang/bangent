"""Maintainer only. A review is read-only; publication needs a separate approval of that review."""
import argparse
import json
import os
from pathlib import Path
import tempfile

from release import REPO, bundle, candidate, digest, readback, require, run


def api(path, *args):
    return json.loads(run('gh', 'api', 'repos/' + REPO + '/' + path, *args))


def green(branch, sha, jobs, *, tag=False):
    query = 'event=push&branch=' + branch + ('' if tag else '&head_sha=' + sha)
    runs = api('actions/workflows/ci.yml/runs?' + query)
    require(runs['total_count'] == 1, 'expected one natural CI run: ' + branch)
    ci, = runs['workflow_runs']
    require(ci['event'] == 'push' and ci['head_branch'] == branch and ci['head_sha'] == sha
            and ci['run_attempt'] == 1 and ci['status'] == 'completed' and ci['conclusion'] == 'success',
            'not first-attempt green: ' + branch)
    result = api(f'actions/runs/{ci["id"]}/jobs?per_page=100')
    passed = {job['name'] for job in result['jobs'] if job['conclusion'] == 'success'}
    require(jobs <= passed, 'missing required jobs: ' + branch)
    return ci['id']


def verified_assets(version, sha, run_id):
    with tempfile.TemporaryDirectory() as directory:
        run('gh', 'run', 'download', str(run_id), '-R', REPO, '-n', 'web-release', '-D', directory)
        assets = {p.name: p.read_bytes() for p in Path(directory).iterdir()}
    receipt = json.loads(assets['images.json'])
    readback(receipt, version, sha)
    compose, env = (run('git', 'show', sha + ':deploy/' + name).decode() for name in ('docker-compose.yml', '.env.example'))
    require(assets == bundle(receipt, compose, env), 'CI bundle differs from approved sources and verified roots')
    return assets


def draft_identity(draft):
    # Download counts can change during verification.
    return ([draft[k] for k in ('id', 'name', 'body', 'target_commitish', 'draft', 'prerelease', 'tag_name')],
            [[a[k] for k in ('name', 'id', 'state', 'size', 'digest')] for a in draft['assets']])


def review(version, sha, draft_id, notes, publish_approved=None):
    candidate(version, sha)
    require(run('git', 'rev-parse', 'HEAD').decode().strip() == sha, 'check out the approved commit')
    jobs = {'check', 'images', 'readback'}
    run_id = green(version, sha, jobs, tag=True)
    assets = verified_assets(version, sha, run_id)
    previous = api('releases/latest')['id']
    pages = api('releases', '--paginate', '--slurp')
    require([r['id'] for page in pages for r in page if r['tag_name'] == version] == [draft_id], 'ambiguous draft')
    path = f'releases/{draft_id}'
    draft = api(path)
    require(draft['id'] == draft_id and draft['draft'] is True and draft['prerelease'] is False
            and draft['name'] == 'Bangent ' + version and draft['tag_name'] == version
            and draft['target_commitish'] == sha and notes.strip() and draft['body'].encode() == notes,
            'draft, target or notes changed')
    files = draft['assets']
    require(sorted(a['name'] for a in files) == sorted(assets), 'missing, duplicate or extra assets')
    for asset in files:
        data = assets[asset['name']]
        require(asset['state'] == 'uploaded' and asset['size'] == len(data) and asset['digest'] == digest(data),
                'draft asset metadata mismatch')
        downloaded = run('gh', 'api', '-H', 'Accept: application/octet-stream', f'repos/{REPO}/releases/assets/{asset["id"]}')
        require(downloaded == data, 'draft download mismatch')
    main_id = green('main', sha, {'check', 'image-check'})
    require(green(version, sha, jobs, tag=True) == run_id, 'tag run changed')
    for ref in ('heads/main', 'tags/' + version):
        obj = api('git/ref/' + ref)['object']
        require(obj['type'] == 'commit' and obj['sha'] == sha, 'moved main or tag')
    evidence = {'version': version, 'revision': sha, 'main': main_id, 'tag': run_id, 'previous': previous,
                'draft': draft_id, 'notes': digest(notes), 'assets': {a['name']: [a['id'], a['digest']] for a in files}}
    record = json.dumps(evidence, sort_keys=True)
    if publish_approved is None:
        print(record, 'Review fingerprint: ' + digest(record.encode()), sep='\n')
        return
    require(not os.getenv('CI') and not os.getenv('GITHUB_ACTIONS') and publish_approved == digest(record.encode()),
            'manual approval of this exact review required')
    require(api('releases/latest')['id'] == previous and draft_identity(api(path)) == draft_identity(draft),
            'release changed; stop')
    public = api(path, '--method', 'PATCH', '-F', 'draft=false', '-f', 'make_latest=true')
    require(public['id'] == draft_id and public['draft'] is False and public['prerelease'] is False
            and api('releases/latest')['id'] == draft_id, 'check public state manually; never retry')
    print('Published', version, draft_id)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('version')
    parser.add_argument('sha')
    parser.add_argument('draft_id', type=int)
    parser.add_argument('notes', type=Path)
    parser.add_argument('--publish-approved', metavar='INDEPENDENTLY_APPROVED_FINGERPRINT')
    args = parser.parse_args()
    review(args.version, args.sha, args.draft_id, args.notes.read_bytes(), args.publish_approved)
