# Retrieval comparison: <question or short title>

**Verdict:** <Lead with answer quality: what did each agent correctly explain, miss, or decline to guess? Give one concrete detail. Then state the relevant trade-off.>

**Question:** <verbatim first user message, identical in both arms>

**Conditions:** <fixture and project; harness/version; model and reasoning; named setups/builds; memory and search settings; what each arm could read (no raw transcripts for a plain-agent baseline); runs per arm>. Keep hashes, run IDs and source references in the private experiment record. Note any differences besides the intended treatment.

| Per scored question                                       | Baseline: <setup> | Comparison: <setup> |
| --------------------------------------------------------- | ----------------: | ------------------: |
| Answer time (s): user message → final answer              |                   |                     |
| Launcher wall time (s); state what it includes            |                   |                     |
| Input tokens, excluding cache reads/writes                |                   |                     |
| Cache-read tokens                                         |                   |                     |
| Cache-write tokens                                        |                   |                     |
| Output tokens                                             |                   |                     |
| Reasoning tokens, if separately reported                  |                   |                     |
| Harness-reported turn cost (USD)                          |                   |                     |
| Model responses, including tool-call steps                |                   |                     |
| Top-level tool calls / Weft graph calls                   |                   |                     |
| Weft semantic search available?                           |                   |                     |
| Search actually used: keyword / semantic / both / neither |                   |                     |
| Keyword searches: tool and exact terms or patterns        |                   |                     |
| Semantic searches: tool and exact query text              |                   |                     |
| Retrieval path (what was actually read)                   |                   |                     |
| Correctness: facts recovered / missed or unsupported      |                   |                     |
| Valid original entry IDs cited in the final answer        |                   |                     |

**Evidence and limits:** <Grade both answers against the same source entries. Distinguish what was proposed, reported and verified. Note incomplete answers, failures, excluded costs, or invalid attempts. Link private artifacts only in private reports.>

## Shareable benchmark image

The report is the record; the image is a summary for someone who has never used Weft. Start with [benchmark 02’s SVG](assets/retrieval-benchmark-02.svg) for the visual layout and [03](assets/retrieval-benchmark-03.svg) for an example with harness metadata. Do not shrink the report table into an image. A reader seeing only the PNG should be able to say what was compared, what answer each agent delivered, and whether Weft helped on that question.

1. Keep the 1200 × 740 cream canvas, numbered label, two-line outcome headline, one context line, dark three-column metric strip, **What each answer caught**, and a short limitations footer.
2. Name the harness and version, model, project or task, and both setups in the context line. Example: “OpenCode 1.18.27 · GPT-5.1 · Same Ketzai checkout · With Weft vs. without Weft.” Report what actually ran; verify model and agent against both live sessions. Do not describe an instruction or version comparison as Weft vs. no Weft, or a transcript-enabled control as plain or source-only.
3. Lead with what the user learned, not a plugin change. Make answer quality visible even if both got it right. Choose up to three useful figures (e.g. parts answered correctly, time to answer, reported turn cost). Label units and comparison order. When answers differ in quality, label cost per turn with what each turn delivered (e.g. “Answered vs. asked for the ticket”), not as the price of two equivalent answers. Named parts of one question are not a success rate. Use **question to final answer** for user-facing time; keep sandbox startup and preflight in the full report.
4. Give a concrete fact each answer recovered or missed. Distinguish evidence fetched from evidence cited. State the sample size and relevant exclusions; do not imply typical performance or hide an unfavorable result. Leave exact searches, token breakdowns, and tool counts in the report.
5. Save matching numbered SVG and PNG files under `docs/assets/`. Render the SVG at native size, inspect the PNG for clipping and legibility, and check names, numbers and arm order against the report. Link both files and give the SVG meaningful alt text in the [benchmark index](retrieval-benchmarks.md).

## Counting rules (Pi and OpenCode)

- Report every row in this order, even for a candidate-vs-current comparison. Use `not recorded` with a reason when unavailable; **zero means measured zero**. For multiple pairs, keep each pair and state how any aggregate was calculated.
- Score the first user turn only, including every assistant model response and intervening tool call through the final response. For the named-fixture launcher, use the scored session under `<output>/live/` (Pi JSONL under `live/sessions/`, OpenCode session DB under `live/`). For the original Pi launcher, use `<scored-output>/sessions/*.jsonl` directly; exclude the separate `--check` output. In either layout, do not score a probe, a title-generation session, or a later follow-up. A stopped response promising more work is scored as delivered, not as a successful answer.
- **Answer time** starts at user-message creation and ends at completion of the final assistant response. Do not substitute launcher elapsed time, sum model latencies, or silently use an assistant start timestamp as completion. Record launcher wall time separately. Named-fixture `run` includes its automatic preflight; do not add a separately invoked offline check or disposable live probe. For the original Pi launcher, time the live invocation separately from manual checks.
- **Pi:** use its session JSONL. Sum each scored assistant message’s `usage.input`, `cacheRead`, `cacheWrite`, `output` and `cost.total` once. Count top-level `toolCall` blocks. Inspect `codemode` calls/results for nested graph calls; a skill read is not a graph call. Use the user and final response event times, checking timestamp semantics for the installed version.
- **OpenCode:** use a local export of the scored session, or open its private `live/` session DB read-only. For assistant messages belonging to the scored user message, sum `tokens.input`, `tokens.cache.read`, `tokens.cache.write`, `tokens.output`, `tokens.reasoning` and `cost` once per message. Time is final assistant `time.completed` minus user `time.created` (milliseconds). Count tool parts once, recording failed calls as attempts; don't add step-finish usage to message usage again.
- Use the harness's token categories; disclose any overlap (e.g. reasoning included in output) rather than adding reasoning again. Label costs as reported or estimated, **not a verified bill**. Report missing usage as unknown, not free. Retrieval-turn cost excludes graph construction, embeddings, setup, and unrecorded auxiliary requests; itemize those separately if measured.
- Classify search from scored tool calls, not settings or agent narration. Grep and Cypher text predicates are keyword searches; an embedding/vector query is semantic. A graph traversal or citation lookup alone is neither. Record attempts even when they yield no hits or fail, and label the outcome. Use `none` for an observed absence, `not recorded` for a missing trace, and redact sensitive query text in public reports.
- Evidence returned by a tool is not a citation in the final answer. Count distinct, valid original entry IDs actually cited there. A tool being registered, called, and returning useful evidence are three different observations.
