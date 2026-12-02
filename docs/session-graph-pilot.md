# Session graph pilot: five sessions, one project

**Historical proposal, not the current implementation.** See [How a reviewed session becomes a Weft memory](memory-pipeline.md) for the actual pipeline, database and graph. The original pilot question was: Can Pi answer “What changed between these sessions?” and point to the original evidence on both sides? Correctly saying “no later resolution found” counts as useful behavior.

## Inputs and boundary

Hand-pick five frozen Pi branches from one project. Use the existing planner session as an anchor, include at least one genuine follow-up, and use the unrelated changelog session as a negative control. Record expected links and a cross-session question before model runs. Keep the manifest, transcripts, and graph under `.local/`; only reviewed material goes to an external model. No automatic scanning. Use a separate pilot LadybugDB file, not the live v1 message database.

Each manifest record binds an existing consolidation result to its reviewed transcript, project, original session ID, leaf entry ID, and last included source timestamp. One fixed extraction per branch in this pilot. Reject duplicate identities with conflicting contents; don't silently overwrite. Current result JSON alone isn't enough: it lacks the source identity needed to resolve its evidence IDs globally.

## What goes into the graph

- One consolidation node per frozen branch, with its passage and source identity.
- `Consolidation → HAS_TAKEAWAY → Takeaway → CITES → SourceEntry`. Keep takeaway text and scope. Schema v3 uses four independent scores instead of the original single kind. A source entry is identified by `(session ID, entry ID)`; keep its reviewed blocks together in source order. Reject unresolved citations. Don't depend on the live Message table: hindsight inputs can include tool events.
- If Pi explicitly records a fork and the parent is present, record that lineage separately. The last included entry of the parent snapshot need not be the fork point. Do not infer ancestry from timestamps or similarity.
- A semantic edge runs **later consolidation → earlier consolidation**. It carries `follows_up` or `corrects`, a short explanation, and the two supporting takeaway IDs. This is a proposed interpretation, not a mutation of either source. A correction requires evidence that an earlier assertion was wrong; answering a previously open question is a follow-up. No edge for mere topical overlap, ambiguity, or insufficient support.

## Three small steps

1. **Prove the evidence path first.** Import one existing result and transcript atomically. Inspect passage → takeaway → cited entry with read-only Cypher. Reimport adds no duplicates; a bad citation leaves no partial graph.
2. **Prove a link.** Compare a known related pair and an unrelated pair. Give the model the two passages and numbered takeaways. It may propose a relation and supporting takeaway on each side, or return none. Validate IDs and direction, then manually check the cited passages against the source entries before accepting an edge. At most one strongest supported edge per pair for this experiment.
3. **Run the five-session test.** Order snapshots by last included source timestamp, tie-breaking by source identity. Compare each with up to four earlier snapshots in the same project (ten distinct pairs total for five). An unchanged pair shouldn't trigger another paid comparison; record reviewed no-link outcomes as well as accepted links. Give a fresh Pi CLI session a read-only graph lookup starting at the known anchor, not the answer. Compare with the anchor passage alone.

## Done when

Pi follows a link and cites a source entry from each session to explain a verified change; it does not connect the unrelated control or claim that missing evidence proves failure. Inspect false links and missed links against the prewritten expectations. Five sessions test the design, not retrieval quality at scale.

**Deferred:** wider candidate search, automatic acceptance, cron, resumed-branch updates, live database migrations, summaries of summaries, and a general-purpose graph API.
