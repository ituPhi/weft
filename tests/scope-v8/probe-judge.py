"""Replay just the v8 B/F judgment: change 'anonymous' to 'guest', not the prompts.
Run after run.py. Each condition gets three live calls; save every decision locally.
"""
import json
import subprocess
from pathlib import Path

base = Path('.local/scope-v8')
source = base / 'guest'
out = base / 'judge-wording'
out.mkdir(exist_ok=False)
for word in ('anonymous', 'guest'):
    batch = out / word
    run = batch / 'run'
    run.mkdir(parents=True)
    (batch / 'manifest.json').write_bytes((source / 'manifest.json').read_bytes())
    for sid in ('B', 'F'):
        (run / sid).mkdir()
        for relative in (f'{sid}.transcript.json', f'run/{sid}/classified.json'):
            data = (source / relative).read_text()
            if sid == 'F':
                assert data.count('anonymous') == 1
                data = data.replace('anonymous', word)
            (batch / relative).write_text(data)
    (run / 'pairs.json').write_text(json.dumps({'decisions': [
        {'later': 'F/takeaway-1', 'earlier': ['B/takeaway-1']}]}))
for n in range(3):
    for word in ('anonymous', 'guest'):
        run = out / word / 'run'
        subprocess.run(['node', '--env-file-if-exists=.env',
                        'scripts/test-session-relationships.mjs', run, run/'pairs.json'], check=True)
        (run/'relationships.json').rename(run/f'relationships-{n+1}.json')
