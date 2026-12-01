// A Pi JSONL file can contain alternate timelines. Only follow the selected leaf.
export function walkPiBranch(
  entries,
  leafId = entries.at(-1)?.id ?? null,
  invalidBranch = (id) => `Invalid branch at entry ${id}.`,
) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const branch = [];
  const visited = new Set();
  for (let id = leafId; id !== null; ) {
    const entry = byId.get(id);
    if (!entry || visited.has(id)) throw new Error(invalidBranch(id));
    visited.add(id);
    branch.push(entry);
    id = entry.parentId;
  }
  return branch.reverse();
}

export { redactReviewText as redactPiText } from "./review-text.mjs";
