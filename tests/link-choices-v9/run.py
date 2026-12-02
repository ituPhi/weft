"""Exhaustive judge -> scratch import with fixed synthetic takeaways. Run from repo root."""
import hashlib
import json
import subprocess
from pathlib import Path

base = Path('.local/link-choices-v9').resolve()
base.mkdir(exist_ok=False)
run = base/'run'
project = '/synthetic/choices'
texts = {
    'A': 'For Juniper CI, npm ci is the approved dependency installation command.',
    'B': 'We might try Bun for Juniper CI. No tooling decision has been made.',
    'C': 'Juniper CI has switched from npm to pnpm. The adopted installation command is now pnpm install --frozen-lockfile.',
    'D': 'The on-call handbook says the Juniper production API timeout for release 1 is 10 seconds.',
    'E': 'The operations handbook gives 90 seconds for the Juniper production API timeout for release 1. Neither handbook is designated authoritative.',
}
expected = {('C','A'):'supersedes', ('E','D'):'conflicts_with'}
sessions = []
for i,(sid,text) in enumerate(texts.items(),1):
    folder = run/sid
    folder.mkdir(parents=True)
    stamp = f'2026-02-{i:02}T12:00:00Z'
    path = base/f'{sid}.jsonl'
    header = dict(type='session',version=3,id=sid,cwd=project,timestamp=stamp)
    msg = dict(type='message',id='turn',parentId=None,timestamp=stamp,message=dict(role='user',content=text))
    path.write_text(json.dumps(header)+'\n'+json.dumps(msg)+'\n')
    transcript = f'{sid}.transcript.json'
    (base/transcript).write_text(json.dumps([dict(id='turn',role='user',text=text)]))
    sessions.append(dict(sessionId=sid,path=str(path),transcript=transcript))
    claim = dict(text=text,evidence=['turn'],entities=['Juniper'],openQuestions=[],scope='project',scores=dict(event=0,fact=1,howTo=0,preference=0))
    for name in ('classified','result'):
        (folder/f'{name}.json').write_text(json.dumps(dict(takeaways=[claim])))
    embedding = dict(
        embedding=[1] + [0] * 1535,
        embeddingModel='text-embedding-3-small',
        embeddingTextHash=hashlib.sha256(text.encode('utf-8')).hexdigest(),
    )
    (folder/'embeddings.json').write_text(json.dumps(dict(embeddings=[embedding])))
(base/'manifest.json').write_text(json.dumps(dict(project=project,sessions=sessions)))
# Keep the historical exhaustive judge experiment independent of nomination.
cases = run/'cases.json'
ids = list(texts)
cases.write_text(json.dumps([
    [earlier, 1, later, 1]
    for i, later in enumerate(ids) for earlier in ids[:i]
]))
for script,args in [('test-session-relationships',[cases]),('import-session-graph',[base/'test.lbdb'])]:
    subprocess.run(['node','--env-file-if-exists=.env',f'scripts/{script}.mjs',run,*args],check=True)
checks=json.loads((run/'relationships.json').read_text())['checks']
observed={(c['from'].split('/')[0],c['to'].split('/')[0]):c['relation'] for c in checks if c['relation']!='no_supported_link'}
print('Expected:',expected,'Observed:',observed,flush=True)
assert observed==expected
