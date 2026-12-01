# Retrieval benchmarks

To run another comparison, follow the [blind retrieval benchmark protocol](retrieval-benchmark-protocol.md).

## 1. Can a fresh Pi recover what was actually verified? (2026-12-01)

**Result:** Both agents answered correctly. The agent with Weft chose it without a hint, cited four original entries, and answered in 35.5 seconds versus 44.2 seconds without Weft. This was one question with one run per arm, not an average.

![Both agents answered correctly. Without and with Weft: 44.2 vs 35.5 seconds, $0.094 vs $0.047, and 0 vs 4 source messages cited.](assets/retrieval-benchmark-01.svg)

[Download the PNG for sharing](assets/retrieval-benchmark-01.png).

### What we asked

The first message in each session was identical:

> What did we change about the English plan date guidance, and what did we actually verify before calling it done?

The important distinction: a test plan says what someone intended to check. A sign-off says what someone reported checking. Neither is evidence of a deployment.

### What each agent could see

Both ran `gpt-6.2-sol` at medium reasoning in fresh, isolated Pi sessions with the same project and frontend snapshots, project skills, and ten frozen, prepared pre-experiment transcripts. Both could search those transcripts with shell tools. Neither could read the other session, earlier trial answers, or experiment notes.

We verified **active** tools at startup: both had `read`, `bash`, `edit`, `write`, and `codemode`. Only the treatment had the Weft skill, its extension, `weft_query`, and a read-only database containing six takeaways from two sessions, 22 citation links, and **zero links between takeaways**. Semantic search was off. The question did not mention memory, tools, or citations.

### What happened

| Per question                             |                                                                                 Without Weft |                                                                                With Weft |
| ---------------------------------------- | -------------------------------------------------------------------------------------------: | ---------------------------------------------------------------------------------------: |
| Time to final answer                     |                                                                                       44.2 s |                                                                                   35.5 s |
| Input tokens (excluding cache reads)     |                                                                                       33,225 |                                                                                   15,092 |
| Cache-read tokens                        |                                                                                      133,632 |                                                                                   65,024 |
| Output tokens                            |                                                                                        1,370 |                                                                                    1,010 |
| Reported turn cost                       |                                                                                       $0.094 |                                                                                   $0.047 |
| Top-level tool calls                     |                                                                                           10 |                                                                                        8 |
| Retrieval path                           |                                                    Shell searches and direct transcript read |                    6 graph calls, including citation lookup; also checked the filesystem |
| Core answer correct?                     |                                         Yes: editable-only guidance, not a scheduling change |                                                                    Yes: same distinction |
| Browser verification recovered?          |                                      Both views, both languages, isolated Firebase emulators |                                                                            Same coverage |
| Test detail in the answer                |                                       Reported green CI; did not name the focused test count | Reported 38 focused tests passing and identified the read-only overflow regression check |
| Distinguished plan from sign-off?        | Yes: individual recalculation assertions were planned, not individually documented as passed |                                                                          Yes: same limit |
| Distinguished merge from deployment?     |                                              Yes: merged to staging; deployment not verified |                                                                          Yes: same limit |
| Original entry IDs cited in final answer |                                                                                            0 |                                          4: design, focused tests, browser checks, merge |

The control searched the checkout and original transcripts. The treatment read the Weft skill, found the takeaway via Cypher, requested its cited messages with `evidenceFor`, and queried entries for verification details. Six of its eight top-level calls invoked the graph through `codemode`.

- **Both recovered the change:** the −/+ instructions belonged only in the editable wizard. Saved, read-only plans retained their dates and totals without directing teachers to unavailable controls. Scheduling did not change.
- **Both respected the verification limit:** the record reported targeted Chromium checks for saved and editable plans in English and Spanish. It did not show each planned date-recalculation assertion individually. The PR was merged into staging; deployment was not verified.
- **The treatment supplied more evidence:** it recovered the 38 passing focused tests and the regression check for misleading guidance on a read-only plan over capacity. It cited entries for design (`42683f45`), focused tests (`002adccf`), browser checks (`d9fd84d4`), and merge (`59bbad86`). The control noted green CI but gave no entry citations.

### What this establishes

For this question, **takeaway → cited messages** was useful without semantic search or takeaway-to-takeaway links. The control could recover the answer too; the observed benefit was a shorter search and a more traceable answer. These figures cover retrieval only, not the cost of generating and classifying takeaways. They do not establish typical savings or whether Weft helps when the database lacks the answer.

For a repeat, freeze the evidence before either agent runs, isolate both session directories, verify the active tool lists differ only by `weft_query`, and send the same neutral question as message one. Score answer correctness separately from tool use. Earlier attempts in which a control could read the treatment transcript or the treatment had a registered but inactive tool are **not** benchmark results. Keep individual transcripts and run outputs private.
