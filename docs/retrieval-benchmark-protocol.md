# Run a blind retrieval comparison

Benchmarks are on demand, not a prerequisite for changing Weft. Run only the comparison the user asks for:

- **Against no Weft:** does memory help on this question?
- **Against a previous Weft version:** what difference did the change make?

There is no fixed question set or required number of runs. The [benchmark index](retrieval-benchmarks.md) records earlier conditions; do not copy a historical transcript-enabled control into a new plain-agent comparison. For a version comparison, give both agents Weft and vary the version being tested.

For new Pi or OpenCode comparisons on Linux, use the [named-fixture launcher](../benchmarks/isolated/BENCH.md). The [original Pi launcher](../benchmarks/isolated/README.md) remains available. The code belongs in `benchmarks/isolated/`; the evidence, database, local configuration and run outputs do not. The historical settings below describe benchmark 01, not requirements for every comparison.

## 1. Freeze the question and the evidence

Before running either arm, write down the exact neutral question, the expected facts, the original entries supporting them, and anything the record does **not** establish. For example, a merged PR is not a verified deployment. Example: “Why did the team choose this approach, and what did they verify before calling it done?” Do not name a retrieval tool or point the agent to an evidence location. Any citation requirement must be identical in both arms.

Freeze the reviewed project source (including any relevant frontend source) for both arms. Keep historical transcripts separate: use them privately to build the treatment DB and grade answers, not as sandbox inputs. Close and checkpoint the DB before copying. Record the snapshot revisions or hashes, session selection, DB schema and counts, harness name and version, model, reasoning level, and search settings. Keep private inputs, transcripts, credentials, and per-run outputs out of Git. Obtain approval for the material the model may see in **either** arm.

## 2. Isolate the two sessions

Use the same harness in both arms. Give both sessions the same frozen project source and separate private output directories. For plain-agent vs. Weft comparisons, never expose transcripts, previous sessions, or answer keys to either arm. Only the Weft setup receives the graph. A run with review transcripts mounted is invalid for this comparison.

### Historical Pi configuration for benchmarks 01 and 02

Benchmark 01 used Linux Bubblewrap (`bwrap`), not separate tabs as an isolation mechanism. The same staged source snapshots were mounted at the same paths in both arms. They were not full Git clones. Both benchmarks mounted ten prepared transcripts read-only in both arms. Benchmark 01 used the sandbox’s Pi session tree for that mount. Each Pi got a **fresh, empty private session-output directory**, including on retries. Do not mount the enclosing experiment directory, host Pi history, answer key, other arm, or host-control sockets. That historical control could search transcripts with `bash`; it was not a plain-agent baseline. Do not reproduce that mount in new plain-agent comparisons.

The launcher started from `bwrap --unshare-all --clearenv`, supplied a private `/proc`, `/dev` and temporary directory, and mounted the runtime, system tools, and selected fixtures explicitly. Each network namespace used loopback and a small TLS pass-through relay restricted to the model and authentication destinations (`chatgpt.com` and `auth.openai.com` for this provider). No host shell or terminal-control service was exposed. Use only the authentication needed for the trial; never copy credentials into published artifacts. Tabs are optional: they make the two runs observable but do not protect files.

| Configuration                            | Control                                        | Treatment                                                                                           |
| ---------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Model, project skills, reviewed evidence | Identical                                      | Identical                                                                                           |
| Pi discovery                             | `--no-mcp --no-extensions -e builtin:codemode` | Same                                                                                                |
| Active tool additions                    | `--tools +codemode`                            | `--tools +codemode,+weft_query`                                                                     |
| Memory                                   | No Weft files, skill or DB                     | Explicit `-e /opt/weft/extensions/weft-mem.ts` (discovers its skill); read-only DB copy and runtime |
| Output                                   | Private `--session-dir`                        | Different private `--session-dir`                                                                   |

Pin the same `--model` and `--thinking` in both. Set `WEFT_CAPTURE=0`; on the treatment set `WEFT_DB_PATH` to the mounted DB and `WEFT_PROJECT` to its imported project identity. Benchmark 01 used `WEFT_SEMANTIC_SEARCH=0`. Do not import live global extensions or skills that can reach host sessions. These flags configure Pi **inside** the sandbox; alone they are not isolation.

## 3. Preflight before spending a scored turn

The named-fixture launcher runs offline wiring and isolation checks automatically before `open` or `run`. Use its standalone `check` for a no-credentials dry run. The original Pi launcher requires a separate `--check` for each arm. Use equivalent manual checks for a custom sandbox:

- Put a harmless marker in each private output directory. From each sandbox, verify its own marker is readable and the other marker is unreadable at both its host and sandbox paths. Verify that both arms can read the same fixtures, and the control cannot open the experiment DB.
- Compare the tools each agent can actually call. For a no-Weft control, only the treatment should have the Weft tool and skill. For example, in Pi use `pi.getActiveTools()`, not `getAllTools()`, which also lists tools that may not be callable.
  Treat a failed check as an invalid setup, not as a benchmark result. Offline checks do not validate provider authentication or live embedding quality. If separately approved, use a **disposable live treatment session** to ask for a harmless count (`MATCH (t:Takeaway) RETURN count(t) AS n`) or an unrelated semantic lookup through the agent’s Weft tool. A direct database count does not test that tool path. This optional probe may cost money; never reuse its output directory or count it as part of the scored turn.

## 4. Run and score

Launch both arms with the exact question as message one. Do not suggest a tool or help a stuck agent mid-turn. Save the first complete answers and tool traces. Check whether the treatment actually queried Weft and read source messages. **An available but unused tool is a valid behavioral result**; an unavailable tool is not. If one agent read the other’s transcript, discard the comparison.

Use the [standard comparison report](retrieval-report-template.md) for **every** scored comparison, whether reported in chat, a private note, or these docs. Keep its rows even if a value wasn't recorded. Collect launcher wall time per invocation and retain the live session record so answer time, tokens, and cost can be extracted without a rerun.

| Record per arm   | How to score it                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correctness      | Compare each claim with the frozen source record, not with the other answer. Note unsupported claims and missed facts.                                                       |
| Evidence quality | Count valid source citations; distinguish user decisions, assistant reports, and independently observed outcomes.                                                            |
| Retrieval path   | Record top-level tool calls and graph calls separately; distinguish reading a skill from using the graph.                                                                    |
| Efficiency       | Time from user message to final answer; input, cache-read and output tokens; harness-reported turn cost. Exclude memory-building costs explicitly or report them separately. |

For a public image, follow the [shareable image checklist](retrieval-report-template.md#shareable-benchmark-image): show the answer-quality result and tested harness/model at a glance, not the full measurement table.

Publish the neutral question, conditions, results, limitations, and invalidated attempts in [retrieval benchmarks](retrieval-benchmarks.md). One run per arm is an observation, not an average. For a later question, reuse the protocol and frozen fixtures if appropriate, **never the writable session directories**.
