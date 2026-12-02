# Reviewed session source protocol

A source reader answers one question for the batch pipeline: **what evidence was on this timeline through the selected entry?** A harness is a source of evidence, not a separate extraction pipeline. For import commands see the [pipeline guide](memory-pipeline.md#import-a-local-opencode-export).

`lib/session-source.mjs` registers a versioned format, its reader, and its graph session ID prefix. Omitted `format` means Pi v2/v3 JSONL for existing manifests. `readSession(path, format, through?)` returns:

```ts
{
  nativeSessionId: string;
  cwd: string;
  startedAt: string;
  entries: Array<{
    id: string;
    timestamp: string;
    role: "user" | "assistant" | "toolResult";
    origin: "new" | "inherited" | "unknown";
    blocks: ReviewBlock[];
  }>;
}
```

Reader obligations:

- Verify the source format, native ownership, IDs and times. Return an absolute checkout path, timestamps parseable as instants, and stable entry IDs unique within the session. Do not derive IDs from text or array offsets. Choose a graph session ID prefix compatible with the existing `[\w-]+` reference syntax; Pi retains its original IDs.
- Resolve native branch/revert semantics before emitting evidence. Return entries in conversation order, not a sort of timestamps. `through` is inclusive; reject an endpoint outside the selected timeline. Pi can select a branch by its leaf. OpenCode exports already supply message and part order; an assistant's `parentID` is not a Pi branch pointer.
- Emit only review blocks: `{ id, role, origin, text }`, a tool name and local `call` label in place of text, or `{ id, role: 'toolResult', origin, call, status: 'returned' | 'error' }`. All blocks in an entry share its ID and role. Apply the common first-pass text masking. Never forward the raw object, tool arguments/output, hidden reasoning, or attachments. Without verified lineage use `unknown`.
- Write a native fixture test for what is retained, what must be excluded, malformed identities, and endpoint selection. The mixed-harness test exercises the consumer side of the protocol.

**Consumer contract.** Preparation flattens these blocks for human review. `loadReviewedSession` validates that the reviewed blocks are an ordered subsequence on the same checkout; reviews may omit blocks, excerpt text, or omit spans using `[redacted]`. It returns the reviewed text and retained source metadata separately. Sol, Luna, and the graph receive reviewed evidence, never the original text restored from the source. The approved backfill pins this view; `PREVIOUS` points from each retained entry to its predecessor in conversation order. Within-batch nomination ignores timestamps; incremental nomination requires strictly separated windows based on the earliest and latest **cited** timestamps on each side. Neither live capture nor standalone transcript-only model scripts are session readers.
