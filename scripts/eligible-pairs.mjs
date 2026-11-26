import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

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

export async function eligiblePairs(run, manifest) {
  const claims = [];
  for (const { sessionId, path, transcript } of manifest.sessions) {
    const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
    const blocks = await readJson(join(dirname(run), transcript));
    const [header, ...entries] = (await readFile(path, "utf8"))
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    if (header.id !== sessionId || header.cwd !== manifest.project)
      throw Error("Invalid reviewed session identity");
    const reviewed = new Set(blocks.map((b) => b.id));
    const times = new Map(
      entries
        .filter((e) => reviewed.has(e.id))
        .map((e) => [e.id, Date.parse(e.timestamp)]),
    );
    const { takeaways } = await readJson(
      join(run, sessionId, "classified.json"),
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
