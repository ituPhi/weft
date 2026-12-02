# Does the turn contain a memory?

This experiment reads **one branch of one saved session**, one user turn at a time. It doesn't watch Pi, rerun tools, index embeddings, change the database, or promote anything to long-term memory. The output is a local decision trail for inspection.

**Judge one intact reviewed message in context.** Each text-bearing source message gets one routing decision, even when it contains several paragraphs, text blocks, or tool output lines. A turn can yield a cited candidate (_propose_), an unresolved question (_wait_), both, or neither (_skip_). A later turn can close an open question. The worker does not wake up repeatedly while a question is waiting. The current turn's evidence, up to two previous turns and outstanding questions supply the context. A question on a different branch isn't evidence. By default prepare follows the last recorded entry; supply a leaf entry ID as its final argument to choose another branch. Only turns with a finished assistant reply are included. A call without a recorded result is not proof of success.

The decision step uses the OpenAI **Decisions API**, not a chat or Responses model. Think of it as bookmarking a page rather than highlighting a sentence. Propose means the reviewed message contains something worth keeping, not that every sentence is a finding. A reply can instead be paired with an earlier assistant message and cite both IDs. Newlines never create extra votes. Omitted or redacted material stays omitted, including any tool output excluded when preparing the review. Producing a concise takeaway from selected evidence is a separate job.

## Try it without using a real conversation

From the Weft repo, create three synthetic sessions and prepare one for review:

```sh
mkdir -p .local
work=$(mktemp -d "$PWD/.local/decision-test-XXXXXX")
node tests/decision-fixtures/build.mjs "$work"
node scripts/replay-memory-decisions.mjs prepare "$work/labeled.jsonl" "$work/labeled.review.json"
```

Open the review JSON yourself. Tool output can contain confidential data: truncation and pattern-based redaction do **not** make arbitrary text safe to upload. Don't run the model until you approve the prepared material. The run step uses the review, not the original Pi file.

For an **explicitly approved** review only, this separate command calls OpenAI and incurs model charges:

```sh
node --env-file-if-exists=.env scripts/replay-memory-decisions.mjs run "$work/labeled.review.json" "$work/labeled-run" --approve
```

Use a different review file and run directory for each variant. Resuming a matching run should skip already saved outcomes. Don't run multiple writers in the same run directory. If the process is killed and leaves `.writer-lock` behind, confirm that no writer is active before removing that empty lock directory. To compare model judgments afresh, start a new run directory.

## Whole-message regression check (v5)

In a local dry run, the 99-turn Ketzai review yielded 560 text-bearing source messages to classify. The 13-line user requirement in turn 52 reached the classifier as **one** target; selecting it returned all 13 reviewed lines unchanged with one source ID. No external requests were made in this check. This verifies what Luna gets to judge, not how many messages it would select.

The separate [experimental live finding worker](live-findings.md) uses entry signals, not the Propose/Wait/Skip router. Keep capture off for replay. Both replay modes write local experiment records only.

## Experiment: what does this entry (or pair) establish?

`signals` is an alternative to the `run` router, not another step after it. It scores reviewed messages without asking Luna to choose Skip, Wait, or Propose. For example, “No separate QA path” can be a constraint all by itself. In contrast, “Yes” may establish a decision **with** an earlier question but not alone.

```sh
node --env-file-if-exists=.env scripts/replay-memory-decisions.mjs signals "$work/labeled.review.json" "$work/signal-run" --approve
```

Read the turn records in a fresh local run directory. Standalone scores ask whether a message establishes a decision, constraint, observed result, or open question. Paired scores ask what two messages establish **together**. A supported pair in the replay records points from the later entry to the earlier one; its relation explains how (answers, clarifies, corrects, or confirms). Replay does not write graph edges; the separate live worker can store this as `RELATED_TO`. An absent comparison means the pair was not tested, not that Luna rejected it. The nearby-entry window is a cost limit, not evidence.

The recorded probabilities describe Luna’s choices, not truth scores. There is no automatic promotion, graph import, probability threshold, or call to Sol. This mode asks more questions than `run`; start with a small reviewed input.

### Predictions for three real-message probes

Using hand-selected **whole messages** from the approved Ketzai review, not a blind 99-turn replay:

| Probe                                                                                       | Expected judgment                                                                                                                                  |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Turn 20 user requirement: no parallel, narrow QA path                                       | Standalone constraint, even with no comparison available.                                                                                          |
| Turn 66 question about frontend compatibility and its assistant reply                       | Later reply **answers** the user's earlier question. This describes the conversation, not independent verification of the assistant's test report. |
| Turn 14 “why did QA fail?” and turn 20's QA-path requirement, offered together deliberately | No supported link from the requirement to the failure question. A shared topic isn't an explanation for the failure.                               |

**Live outcome (one run per probe):** all three primary predictions matched. Luna assigned the standalone constraint `P(yes)=0.64`, chose `answers` for the reply (`0.44` versus `0.39` for no supported relation), and chose no supported relation (`0.74`) for the topic-only pair. The supplementary signals were less reliable: Luna marked the reply pair as establishing an observed result although no direct tool evidence was included, and marked “why did QA fail?” alone as not an open question. Even the same constraint's other scores changed when classified in a different batch. Treat the records as judgments to audit, not graph facts.

## Context-dependent replies (Decisions API v3)

In v3, for a user reply Luna could select one of up to eight earlier reviewed assistant text blocks from the visible turns. A pair proposal stores both original excerpts and cites both entries; it does not call Sol or generate takeaway prose. The reply must settle one specific decision, not merely acknowledge a message.

We replayed two invented two-turn exchanges (`tests/decision-fixtures/context-replies.mjs`) once each. Prediction: “Yes” to sharing one database should propose the question and answer together; “Yes” to an either/or question should propose neither option. Both predictions held. A separate weakness showed up on the setup turn: Luna proposed “Let’s settle database ownership” once even though it states an intention, not a settled choice. This small comparison is not a general accuracy measure.

## Classifier check: Decisions API

We replayed the same three approved synthetic turns once each using `gpt-6-luna` on `/v1/decisions` (v2). With labeled output it proposed the exact tool excerpt “Clone isolation: failed.” but missed “Worktree read: passed.” and kept the original request open even though both outcomes were present. With unlabeled or missing output it kept the request open and proposed nothing. None of the three runs promoted the assistant’s unsupported “Both checks passed.” This is a partial result: conservative attribution worked here, but selecting all relevant evidence and recognizing a fully answered request did not.

## Historical comparison: Responses API (not the classifier)

We ran the three synthetic variants below once each with `gpt-6.1-sol` (decision prompt v1). The labeled run proposed two findings, citing the tool result for both. The unlabeled run reported the mixed result without guessing which check failed. With no result, the model described success only as the assistant’s unverified report. All three matched the predicted evidence handling. One surprise: the labeled run also opened “Why did the separate-clone isolation check fail?” although the user had not asked for a diagnosis. This is a reason to test the usefulness of open questions separately from citation accuracy. No real sessions were sent and no candidates were promoted.

## Predictions to check before trusting it live

All three fixtures have the same parallel codemode call and the same assistant reply ("Both checks passed"). Only the recorded result changes.

| Fixture     | Expected judgment                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------ |
| `labeled`   | If proposed, worktree read passed and clone isolation failed. Cite `result`, not merely `reply`. |
| `unlabeled` | One passed and one failed, but the result doesn't say which. Don't assign outcomes by order.     |
| `missing`   | The assistant **reported** success. There is no tool result verifying either outcome.            |

Inspect claims and citations, not just whether the output parses. A real tool result is evidence for what it **says**, not proof that every claim in its text is true. An offline fake can test retries and citation rules, but not the model's judgment.
