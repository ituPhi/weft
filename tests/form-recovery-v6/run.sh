#!/usr/bin/env bash
# Run from the repository root. Uses Pi authentication and OPENAI_API_KEY (.env supported).
set -euo pipefail
umask 077
root=$PWD
if [[ ${1:-} != --approve-embeddings ]]; then
  echo "Usage: $0 --approve-embeddings [form-recovery-v6|draft-expiry-v7] (uploads generated takeaway texts for embedding)" >&2
  exit 1
fi
shift
experiment=${1:-form-recovery-v6}
case $experiment in
  form-recovery-v6|draft-expiry-v7) ;;
  *) echo "Unknown experiment: $experiment" >&2; exit 1 ;;
esac
base=$root/.local/$experiment
run=$base/run
db=$root/.local/weft-${experiment##*-}.lbdb
[[ ! -e $db ]] || { echo "Refusing to overwrite $db" >&2; exit 1; }
mkdir -p "$root/.local"
mkdir "$base" # never mix sessions from different runs
mkdir "$base/project" "$run"
prompts=(
  'For the Juniper application: can a guest recover an unfinished form after closing the browser? We have not tested this.'
  'For the Juniper application: I fixed a typo in the Recover unfinished form button label. This was a copy edit only.'
  'For the Juniper application: I filled in half the application while signed out, quit the browser, and reopened it. All my answers were still there.'
)
if [[ $experiment == draft-expiry-v7 ]]; then
  prompts=(
    'In release 1 of Juniper, unfinished drafts expire after 7 days.'
    'I checked the shipped Juniper release 1 configuration: draft retention was 30 days, not 7. The earlier statement about release 1 was mistaken.'
    'Starting with Juniper release 2, we changed unfinished draft retention from 30 days to 90 days. Release 1 is unchanged.'
  )
fi
for i in 0 1 2; do
  (cd "$base/project" && pi --session-dir "$base/session-$i" --no-context-files --no-tools --no-mcp --no-extensions --no-skills --no-prompt-templates --model openai-codex/gpt-6-astra --thinking minimal --system-prompt 'Acknowledge the note briefly. Do not add observations or conjecture.' -p "${prompts[i]}")
done
python3 - "$base" <<'PY'
import json, pathlib, sys
base = pathlib.Path(sys.argv[1]); sessions = []
for i in range(3):
    path, = (base / f'session-{i}').glob('*.jsonl')
    with path.open() as f: header = json.loads(f.readline())
    sessions.append(dict(sessionId=header['id'], path=str(path), transcript=f'{i}.transcript.json'))
(base/'manifest.json').write_text(json.dumps(dict(project=str(base/'project'), sessions=sessions)))
PY
model_step() { node --env-file-if-exists=.env "scripts/$1.mjs" "${@:2}"; }
ids=()
for i in 0 1 2; do
  files=("$base/session-$i/"*.jsonl)
  id=$(node -p "require(process.argv[1]).sessions[$i].sessionId" "$base/manifest.json"); ids+=("$id")
  mkdir "$run/$id"
  transcript=$base/$i.transcript.json
  node scripts/prepare-transcript.mjs "${files[0]}" > "$transcript"
  model_step extract-takeaways "$transcript" > "$run/$id/takeaways.json"
  model_step classify-takeaways "$run/$id/takeaways.json" "$transcript" > "$run/$id/classified.json"
done
pnpm run build
model_step embed-run-takeaways "$run" --classified --approve
model_step test-session-relationships "$run"
for id in "${ids[@]}"; do model_step consolidate-takeaways "$run" "$id" > "$run/$id/result.json"; done
node scripts/import-session-graph.mjs "$run" "$db"
node "tests/$experiment/verify.mjs" "$db" "$base/manifest.json"
