import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadReviewedBatch } from "../lib/session-source.mjs";

// [earlier session, takeaway number, later session, takeaway number].
export function pairWindows(claims) {
  const pairs = [];
  for (const later of claims) {
    for (const earlier of claims) {
      if (earlier.sessionId !== later.sessionId && earlier.end < later.start) {
        pairs.push([
          earlier.sessionId,
          earlier.position,
          later.sessionId,
          later.position,
        ]);
      }
    }
  }
  return pairs;
}

export async function eligiblePairs(run, manifest, reviewed) {
  const sessions = reviewed ?? (await loadReviewedBatch(run, manifest));
  const claims = [];
  for (const [sessionId, { entries }] of sessions) {
    const times = new Map(
      entries.map(({ id, timestamp }) => [id, Date.parse(timestamp)]),
    );
    const { takeaways } = JSON.parse(
      await readFile(join(run, sessionId, "classified.json"), "utf8"),
    );
    for (const [index, claim] of takeaways.entries()) {
      const cited = claim.evidence.map((id) => times.get(id));
      if (!cited.length || !cited.every(Number.isFinite))
        throw Error(
          `Invalid citation time: ${sessionId}/takeaway-${index + 1}`,
        );
      claims.push({
        sessionId,
        position: index + 1,
        start: Math.min(...cited),
        end: Math.max(...cited),
      });
    }
  }
  return pairWindows(claims);
}
