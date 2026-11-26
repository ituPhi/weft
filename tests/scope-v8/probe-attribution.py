"""Matched judge-only probe. Prediction: direct -> corrects; attributed -> no link."""
import json
import subprocess
from pathlib import Path

base = Path('.local/scope-v8')
source = base / 'judge-wording' / 'guest'
out = base / 'judge-attribution'
out.mkdir(exist_ok=False)
statement = 'the Juniper launch expiry job deletes unfinished guest drafts after one week.'
claims = {'attributed': 'The FAQ says ' + statement, 'direct': statement.capitalize().replace('juniper', 'Juniper')}
for condition, claim in claims.items():
    batch = out / condition
    run = batch / 'run'
    for sid in ('F', 'B'):
        (run / sid).mkdir(parents=True)
        for rel in [f'{sid}.transcript.json', f'run/{sid}/classified.json']:
            data = json.loads((source / rel).read_text())
            if sid == 'B':
                if isinstance(data, list):
                    data[0]['text'] = claim
                else:
                    node = data['takeaways'][0]
                    node.update(text=claim, entities=['Juniper launch expiry job', 'guest drafts'])
            (batch / rel).write_text(json.dumps(data))
    for rel in ('manifest.json', 'run/pairs.json'):
        (batch / rel).write_bytes((source / rel).read_bytes())
for n in range(3):
    for condition in claims:
        run = out / condition / 'run'
        subprocess.run(['node','--env-file-if-exists=.env','scripts/test-session-relationships.mjs',run,run/'pairs.json'],check=True)
        result = run / 'relationships.json'
        print(condition, json.loads(result.read_text())['checks'][0]['relation'], flush=True)
        result.rename(run / f'result-{n+1}.json')
