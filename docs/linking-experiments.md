# Cross-session linking: live experiment record

These runs used live model calls. “Synthetic” describes the conversations, not the model responses. A **nomination** puts a pair on the judge’s desk; only a supported **judgment** becomes an edge. The [pipeline guide](memory-pipeline.md) describes embedding, local cosine nomination, evidence judging, and graph import. Schema versions below describe the saved observations; runners on the current checkout use today’s pipeline and write the current schema, not a historical reconstruction.

## Exhaustive walk: real-session rerun

This historical rerun used exhaustive comparison instead of nomination. Current automatic linking uses local cosine nomination. On the exact 10 classified takeaways previously shortlisted down to 2 of 32 pairs, the unchanged judge checked all 32 and accepted none. A separate full rerun from the same six reviewed transcripts freshly extracted 12 takeaways; all 48 eligible pairs were checked, with no supported links. The new schema-v6 database has 31 citations and 214 `PREVIOUS` edges. These are model verdicts, not independently established ground truth. Older experiments below describe the pipeline as it ran at the time.

### Retrieval without an explicit link

In a manual query-only Pi test on the exhaustive database, the user asked about a missing worksheet illustration and an earlier incident worth checking. The question did not name the provider, authentication error, or environment. Pi cited messages from both the worksheet investigation and an earlier beta incident. It used the latter as a debugging lead, not proof of the production failure's cause. These citations establish what a previous assistant reported, not independent verification of its traces. This is one successful retrieval, not a recall benchmark.

## Form recovery: semantic starting points (schema v7)

A fresh scratch import of the three synthetic Juniper takeaways was indexed with `text-embedding-3-small`. For “Did anonymous applicants lose their progress?”, literal matching of the four content words returned nothing. Exact project-scoped cosine search ranked the signed-out relaunch report first (0.461), the earlier open question second (0.357), and the button typo third (0.288). Both searches had a three-hit budget. Following the first hit with the same `weft_query` tool returned the original user citation. This is a positive example for finding a starting point, not a recall benchmark or a new relationship. Replay against a fresh current-schema import of the form-recovery fixture using `node --env-file-if-exists=.env tests/form-recovery-v6/compare-search.mjs <scratch-db> .local/form-recovery-v6/manifest.json` (live embedding calls).

### Blind Pi rerun: advertise the search mode

With the same Juniper question, the first isolated session tried literal Cypher first, got no takeaway hits, and scanned summaries and citations. After the extension reported the live semantic-search setting and the skill recommended semantic-first for natural-language questions, a fresh isolated Pi session read the skill, called semantic search first, and cited the correct user entry (`af80e057`). It still used broad Cypher calls rather than narrowing its citation lookup to the returned IDs. One successful rerun shows the behavior is possible, not how often Pi will choose it.

### Blind Pi rerun: scope citations to semantic hits

Seeded a fresh schema-v7 database with 32 synthetic sessions from a different project (`tests/scoped-citations/build.mjs`), then imported the three Juniper sessions and indexed only their approved takeaways. The unscoped citation traversal with `LIMIT 20` returned 20 other-project rows in the control query. The revised skill showed how to filter by returned takeaway IDs. Given the same blind question in a fresh Pi session, the tool trace was: read skill → semantic search → one Cypher citation lookup with `WHERE t.id IN [...]` containing the three Juniper hit IDs. Pi cited `af80e057` and distinguished one reported recovery from general reliability. No unrelated citations were fetched. This is one observed agent run, not a guarantee of future tool choices.

### Follow-up search from a takeaway

On the same indexed fixture, we tested the skill’s fallback directly through `weft_query`, without consulting the known `ANSWERS` edge. We used the original guest-recovery takeaway text as the search question. The starting takeaway ranked first (1.000); after excluding its session, the reported successful recovery (0.660) ranked above the button typo (0.497). Following the first remaining hit through `CITES` returned the original user report. This tests the tool sequence on existing data, not whether Pi autonomously chooses the fallback.

## Form recovery: full pipeline passed

Three fresh Pi sessions discussed the same application. A asked whether guests could recover unfinished forms. B reported fixing a typo on the recovery button. C reported quitting the browser while signed out and finding the answers intact on reopening. The prompts did not tell the models which sessions to link.

| Pair examined (shown later → earlier) | Judge’s decision | What the messages supported                       |
| ------------------------------------- | ---------------- | ------------------------------------------------- |
| B → A                                 | No link          | A button-label edit didn’t test recovery.         |
| C → A                                 | `ANSWERS`        | The reported test addressed the earlier question. |
| C → B                                 | No link          | The test didn’t address the wording change.       |

The selector nominated all three pairs; the judge made the distinction in this run. A read-only query confirmed exactly one takeaway edge and followed both `CITES` relationships to the original user statements. **v6 names the test dataset, not a new storage schema:** `.local/weft-v6.lbdb` uses schema v5.

To verify that saved result without model calls, run from the repository root:

```sh
node tests/form-recovery-v6/verify.mjs .local/weft-v6.lbdb .local/form-recovery-v6/manifest.json
```

The database and manifest are local, not included in a fresh clone. The [versioned experiment](../tests/form-recovery-v6/README.md) includes the prompts, run instructions, and assertions for generating a fresh result.

## Draft expiry: correction vs later policy change (v7)

Three fresh synthetic Juniper sessions went through the full pipeline. A claimed release 1 retained drafts for 7 days. B reported checking the shipped configuration: release 1 used 30 days, not 7. C reported changing retention from 30 to 90 days in release 2, leaving release 1 unchanged. The selector nominated all three eligible pairs.

| Pair  | Stored relation | Interpretation                                                                                                               |
| ----- | --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| B → A | `CORRECTS`      | The release 1 claim was wrong at the time. The read-only check traced both original user statements through `CITES`.         |
| C → B | `ADDS_DETAIL`   | Release 2 changed; B's release 1 finding still stood. No `CORRECTS` edge between them.                                       |
| C → A | `CORRECTS`      | Additional edge, not a predeclared expectation. C also names the prior 30-day value, so it isn't a pure change-only control. |

Both predeclared checks passed. This is one run, not a reliability estimate. To isolate a change-only statement more strictly, repeat C without mentioning the previous value. Database: `.local/weft-v7.lbdb` (schema v5). Run from repo root:

```sh
# New run (requires unused output paths and live model access)
bash tests/form-recovery-v6/run.sh --approve-embeddings draft-expiry-v7
# Verify saved database and citations without model calls
node tests/draft-expiry-v7/verify.mjs .local/weft-v7.lbdb .local/draft-expiry-v7/manifest.json
```

## V8: implicit contradiction and scope mismatch

Two independent synthetic batches each had five earlier sessions competing for three nominations. The five classified inputs were identical across batches. B said the launch FAQ gives guest drafts one week; F reported the launch expiry job purges incomplete applications at 720 hours. Only the user type in F’s source changed: `anonymous` vs `authenticated`. No production prompts were changed. Predictions recorded in `tests/scope-v8/run.py` before the run: F corrects B in the guest case; no F → B edge in the member case.

| Case          | Selector’s F shortlist | Judge on F → B    | Database            | Expected verdict  |
| ------------- | ---------------------- | ----------------- | ------------------- | ----------------- |
| Anonymous     | B, C, E                | No supported link | Zero takeaway edges | Missed correction |
| Authenticated | B, C, E                | No supported link | Zero takeaway edges | Correct rejection |

Read-only queries on both v8 databases confirmed B and F cite the intended source records. Extraction explicitly converted 720 hours to 30 days in both cases. The positive pair therefore reached the judge with the numerical discrepancy intact. The judge reports a label, not a rationale: possible ambiguity between guest and anonymous accounts, or between an FAQ statement and observed behavior, is not a confirmed explanation. One matched pair does not establish general accuracy.

To replay, use `python3 tests/scope-v8/run.py --approve-embeddings` from the repository root only after approving live calls, including embedding generated takeaway text. Requires unused `.local/scope-v8/`. The runner embeds classified texts before automatic nomination and judging. The replay database paths are `.local/scope-v8/{guest,member}/weft-v8.lbdb`.

### Judge-only control: same user wording

We replayed just F → B with the saved guest-case inputs. In the treatment, we changed `anonymous` to `guest` in F’s claim and cited message; nothing else in the judge input changed. Three calls per wording, interleaved, all returned `no_supported_link`. Exact user wording was not sufficient to flip this verdict. These are repeat calls on one pair, not six independent examples. The selector was not rerun and neither database was modified. Historical probe: `tests/scope-v8/probe-judge.py`. The wording probes stage only two sessions but copy the six-session manifest. The current judge validates every manifest session, so these probes and the dependent conflict check below are not runnable as written. A fresh replay needs a synthetic diagnostic manifest matching the two staged inputs.

### Judge-only control: FAQ attribution vs direct assertion

Both versions of B describe the launch expiry job deleting unfinished guest drafts after one week. One prefixes this statement with “The FAQ says”; the other asserts it directly. B's citation matches its wording, B's entities are identical across conditions, and F is the same saved guest-worded 720-hour inspection in both. Prediction: only the direct assertion gets `CORRECTS`. Observed: `no_supported_link` in all three calls per condition. Removing attribution alone did not recover the link. This probes one pair, not general model capability. Historical follow-up: `tests/scope-v8/probe-attribution.py` used the wording probe’s staged inputs. No database changes.

### Judge-only control: ask about conflict directly

With the same direct-assertion pair, cited messages, and `gpt-6-luna` model, we replaced the four-way relation decision with “Based on the cited turns, do the two stated retention periods conflict for the same drafts?” Choices were yes, no, and unclear. All three calls returned **unclear**, not no. Simplifying the question did not surface recognition of a same-draft conflict. The label alone cannot distinguish uncertainty about scope from difficulty comparing durations. Historical follow-up: `tests/scope-v8/probe-conflict.mjs` used the attribution probe’s artifacts. No production prompts or databases changed.

## V9: expanded relationship choices

With five fixed synthetic claims, the live selector nominated four pairs. The judge accepted the adopted pnpm decision as superseding npm, rejected both comparisons involving a tentative Bun proposal, and flagged contradictory timeout values for the same release and environment as a conflict. A read-only query confirmed exactly those two edges in the scratch schema-v6 database. Independently replaying the v8 direct guest-retention pair and its different-user control through the expanded judge still returned no supported link for both. More choices expressed the new cases but did not fix the hard correction.

Replay: build first, then run `python3 tests/link-choices-v9/run.py` (live calls, unused output directory). This fixture supplies fixed chronological cases explicitly to preserve the exhaustive replay; it does not use automatic nomination or extraction. Its synthetic vectors are used only for local import.

## V10: navigation depends on the task; a supported link does not

A judge-independent routing probe gave Luna the same starting question and five possible memories. The distractors included a successful test for the wrong account type, a proposed but unshipped label, and a mock-up review without a persistence test. For the recovery task it picked the signed-out relaunch observation; for the screenshot task it picked the shipped button wording. Both choices held with the candidate order reversed (two tasks, not four independent cases). The production relationship judge, given no routing question, labeled only the relaunch observation `ANSWERS`; it rejected the copy edit as evidence about recovery. This tests fixed synthetic memories, not extraction, database retrieval, or the production nomination step. Replay with `node --env-file-if-exists=.env tests/task-routing-v10/probe.mjs` into an unused `.local/task-routing-v10/`.

## Glossary: positive and negative controls passed

- **Positive:** The selector nominated Friday’s reader test against Monday’s open question. The judge accepted it. Querying the scratch database returned `friday-entry` and `monday-entry` through `ANSWERS` and `CITES`. Tuesday’s spelling fixes stayed unlinked.
- **Negative:** We deliberately attached the glossary question to Tuesday’s takeaway as a misleading annotation and sent Tuesday and Friday directly to the judge. It returned `no_supported_link`: Tuesday’s cited message didn’t establish that question. This tests the judge independently of the selector.

## Six real sessions: comparison, not a pass/fail test

The same 10 takeaways yielded 32 eligible cross-session pairs. The text-only selector nominated one pair and the judge rejected it. The selector given entities and open questions nominated none, so the judge checked none. Both runs produced zero edges, **for different reasons**. Without independently labeling the eligible pairs, this does not establish that zero was correct or that richer annotations improved recall.
