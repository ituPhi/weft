# Form recovery: v6 linking experiment

From the repository root, `bash tests/form-recovery-v6/run.sh --approve-embeddings` creates three fresh synthetic Pi sessions, runs extraction through import, and checks the resulting graph. The flag approves sending the generated classified takeaway texts for embedding before automatic nomination and judging. This runner is for synthetic data; for real sessions, review `classified.json` before approving an upload. Requires configured Pi authentication, Node 24+, pnpm dependencies and `OPENAI_API_KEY`. It uses paid model calls, not a deterministic offline fixture. The script refuses to overwrite existing artifacts.

Expected and observed on the first run: three pairs nominated, two rejected, one `ANSWERS` edge from C (reported successful recovery) to A (open question). B (button copy edit) stayed unlinked. The database check followed both citations to the original user statements. This validates the full pipeline on one controlled case, not general recall.

The database is `.local/weft-v6.lbdb`: v6 identifies this dataset, not its database schema. The first run used schema v5; a fresh run writes the current schema and uses the current prompts and shortlist. To repeat only the read-only assertions without model calls:

```sh
node tests/form-recovery-v6/verify.mjs .local/weft-v6.lbdb .local/form-recovery-v6/manifest.json
```

Sessions, model outputs, and database files are local artifacts and are not committed.
