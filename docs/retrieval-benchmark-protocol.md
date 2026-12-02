# Run a blind retrieval comparison

Benchmarks are on demand, not a prerequisite for changing Weft. Run only the comparison the user asks for:

- **Against no Weft:** does memory help on this question?
- **Against a previous Weft version:** what difference did the change make?

There is no fixed question set or required number of runs. The notes below describe how to reproduce the [first controlled comparison](retrieval-benchmarks.md) when useful. For a version comparison, give both agents Weft and vary the version being tested.

For a new **Pi, no-Weft vs graph-only Weft** comparison on Linux, use the [reusable isolated launcher](../benchmarks/isolated/README.md). The code belongs in `benchmarks/isolated/`; the evidence, database, local configuration and run outputs do not. The historical settings below describe benchmark 01, not requirements for every comparison.

## 1. Freeze the question and the evidence

Before running either arm, write down the exact neutral question, the expected facts, the original entries supporting them, and anything the record does **not** establish. For example, a merged PR is not a verified deployment. Do not mention tools or request citations in one arm but not the other.

Make one immutable set of reviewed inputs: project source, any relevant frontend/worktree source, project skills, and historical transcripts from before the trial. Build the treatment DB from approved sources and close it before copying. Record the snapshot revisions or hashes, session selection, DB schema and counts, harness name and version, model, reasoning level, and search settings. Keep private inputs, transcripts, credentials, and per-run outputs out of Git. Obtain approval for the material the model may see in **either** arm.

## 2. Isolate the two sessions

Use the same harness in both arms. Give each session its own private output directory and access to the same frozen evidence, but not to the other session’s history.

### Pi configuration used in benchmark 01

Benchmark 01 used Linux Bubblewrap (`bwrap`), not separate tabs as an isolation mechanism. The same staged source snapshots were mounted at the same paths in both arms. They were not full Git clones. Ten prepared transcripts were mounted read-only under `~/.pi/agent/sessions/original-project/`. Each Pi got a **fresh, empty private session-output directory**, including on retries. Do not mount the enclosing experiment directory, host Pi history, answer key, other arm, or host-control sockets. The control is allowed to search the original transcripts with `bash`: that is the baseline, not contamination.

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

- Put a harmless marker in each private output directory. From each sandbox, verify its own marker is readable and the other marker is unreadable at both its host and sandbox paths. Verify that both arms can read the same fixtures, and the control cannot open the experiment DB.
- Compare the tools each agent can actually call. For a no-Weft control, only the treatment should have the Weft tool and skill. For example, in Pi use `pi.getActiveTools()`, not `getAllTools()`, which also lists tools that may not be callable.
- In a **disposable treatment session**, have the agent query `MATCH (t:Takeaway) RETURN count(t) AS n` through its configured Weft interface. Compare the result to the expected DB count. A direct Node query only tests the database, not the agent’s tool path.
- Discard the diagnostic sessions. Do not reuse a directory containing their prompts, tool results, or answers. Treat a failed check as an invalid setup, not as a benchmark result.

## 4. Run and score

Launch both arms with the exact question as message one. Do not suggest a tool or help a stuck agent mid-turn. Save the first complete answers and tool traces. Check whether the treatment actually queried Weft and read source messages. **An available but unused tool is a valid behavioral result**; an unavailable tool is not. If one agent read the other’s transcript, discard the comparison.

| Record per arm   | How to score it                                                                                                                                                               |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correctness      | Compare each claim with the frozen source record, not with the other answer. Note unsupported claims and missed facts.                                                        |
| Evidence quality | Count valid source citations; distinguish user decisions, assistant reports, and independently observed outcomes.                                                             |
| Retrieval path   | Record top-level tool calls and graph calls separately; distinguish reading a skill from using the graph.                                                                     |
| Efficiency       | Time from user message to final answer; input, cache-read and output tokens; provider-reported turn cost. Exclude memory-building costs explicitly or report them separately. |

Publish the neutral question, conditions, results, limitations, and invalidated attempts in [retrieval benchmarks](retrieval-benchmarks.md). One run per arm is an observation, not an average. For a later question, reuse the protocol and frozen fixtures if appropriate, **never the writable session directories**.
