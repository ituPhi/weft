# Cross-session linking: live experiment record

These runs used live model calls. “Synthetic” describes the conversations, not the model responses. A **nomination** puts a pair on the judge’s desk; only a supported **judgment** becomes an edge. The [pipeline guide](memory-pipeline.md) describes the two calls.

## Form recovery: full pipeline passed

Three fresh Pi sessions discussed the same application. A asked whether guests could recover unfinished forms. B reported fixing a typo on the recovery button. C reported quitting the browser while signed out and finding the answers intact on reopening. The prompts did not tell the models which sessions to link.

| Pair nominated (later → earlier) | Judge’s decision | What the messages supported                       |
| -------------------------------- | ---------------- | ------------------------------------------------- |
| B → A                            | No link          | A button-label edit didn’t test recovery.         |
| C → A                            | `ANSWERS`        | The reported test addressed the earlier question. |
| C → B                            | No link          | The test didn’t address the wording change.       |

The selector nominated all three pairs; the judge made the distinction in this run. A read-only query confirmed exactly one takeaway edge and followed both `CITES` relationships to the original user statements. **v6 names the test dataset, not a new storage schema:** `.local/weft-v6.lbdb` uses schema v5.

To verify that saved result without model calls, run from the repository root:

```sh
node tests/form-recovery-v6/verify.mjs .local/weft-v6.lbdb .local/form-recovery-v6/manifest.json
```

The database and manifest are local, not included in a fresh clone. The [versioned experiment](../tests/form-recovery-v6/README.md) includes the prompts, run instructions, and assertions for generating a fresh result.

## Glossary: positive and negative controls passed

- **Positive:** The selector nominated Friday’s reader test against Monday’s open question. The judge accepted it. Querying the scratch database returned `friday-entry` and `monday-entry` through `ANSWERS` and `CITES`. Tuesday’s spelling fixes stayed unlinked.
- **Negative:** We deliberately attached the glossary question to Tuesday’s takeaway as a misleading annotation and sent Tuesday and Friday directly to the judge. It returned `no_supported_link`: Tuesday’s cited message didn’t establish that question. This tests the judge independently of the selector.

## Six real sessions: comparison, not a pass/fail test

The same 10 takeaways yielded 32 eligible cross-session pairs. The text-only selector nominated one pair and the judge rejected it. The selector given entities and open questions nominated none, so the judge checked none. Both runs produced zero edges, **for different reasons**. Without independently labeling the eligible pairs, this does not establish that zero was correct or that richer annotations improved recall.
