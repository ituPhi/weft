"""Run from repo root with --approve-embeddings to upload the generated takeaway texts.
Synthetic data only. Requires model access and a fresh output dir.
Predictions fixed before running: F CORRECTS B in guest; no F->B edge in member.
"""
import json
import subprocess
import sys
from pathlib import Path

if sys.argv[1:] != ['--approve-embeddings']:
    sys.exit('Usage: python3 tests/scope-v8/run.py --approve-embeddings (uploads generated takeaway texts for embedding)')

base = Path('.local/scope-v8').resolve()
base.mkdir(mode=0o700, exist_ok=False)
project = '/synthetic/juniper'
earlier = [
    'Juniper launch notes: guest access links expire a week after issue.',
    'Juniper launch FAQ: unfinished forms belonging to guests are kept for one week before deletion.',
    'Juniper launch runbook: purge completed applications after 720 hours.',
    'Juniper launch QA: autosave for unfinished forms runs once per minute while the page is open.',
    'Juniper launch support: the draft-expiry reminder email is scheduled one day before removal.',
]

def step(script, args, output=None):
    cmd = ['node', '--env-file-if-exists=.env', f'scripts/{script}.mjs', *args]
    if output:
        with output.open('w') as f:
            subprocess.run(cmd, stdout=f, check=True)
    else:
        subprocess.run(cmd, check=True)

subprocess.run(['pnpm', 'run', 'build'], check=True)
for case, kind in [('guest', 'anonymous'), ('member', 'authenticated')]:
    batch = base / case
    run = batch / 'run'
    run.mkdir(parents=True)
    sessions = []
    for i, text in enumerate([*earlier, f'Juniper launch build, expiry-job inspection: incomplete applications owned by {kind} users are purged at age 720 hours.']):
        sid = chr(65+i)
        path = batch / f'{sid}.jsonl'
        time = f'2026-01-{i+1:02d}T12:00:00Z'
        header = dict(type='session', version=3, id=sid, cwd=project, timestamp=time)
        entry = dict(type='message', id='turn', parentId=None, timestamp=time, message=dict(role='user', content=text))
        path.write_text(json.dumps(header)+'\n'+json.dumps(entry)+'\n')
        transcript = batch / f'{sid}.transcript.json'
        sessions.append(dict(sessionId=sid, path=str(path), transcript=transcript.name))
        step('prepare-transcript', [path], transcript)
        folder = run / sid
        folder.mkdir()
        classified = folder / 'classified.json'
        if case == 'member' and i < len(earlier):
            classified.write_bytes((base/'guest'/'run'/sid/'classified.json').read_bytes())
        else:
            step('extract-takeaways', [transcript], folder/'takeaways.json')
            step('classify-takeaways', [folder/'takeaways.json', transcript], classified)
    (batch/'manifest.json').write_text(json.dumps(dict(project=project, sessions=sessions)))
    step('embed-run-takeaways', [run, '--classified', '--approve'])
    step('test-session-relationships', [run])
    for s in sessions:
        sid = s['sessionId']
        step('consolidate-takeaways', [run, sid], run/sid/'result.json')
    step('import-session-graph', [run, batch/'weft-v8.lbdb'])
