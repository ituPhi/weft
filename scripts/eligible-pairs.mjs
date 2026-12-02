import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  citationWindows,
  pairWindows,
} from "../lib/pipeline/relationships.mjs";
import { loadReviewedBatch } from "../lib/session-source.mjs";

export { pairWindows };

export async function readClassifiedBatch(run, reviewed) {
  const sessions = [];
  for (const [sessionId, session] of reviewed) {
    const { takeaways } = JSON.parse(
      await readFile(join(run, sessionId, "classified.json"), "utf8"),
    );
    sessions.push({ sessionId, reviewed: session, takeaways });
  }
  return sessions;
}

export async function eligiblePairs(run, manifest, reviewed) {
  const batch = reviewed ?? (await loadReviewedBatch(run, manifest));
  return pairWindows(citationWindows(await readClassifiedBatch(run, batch)));
}
