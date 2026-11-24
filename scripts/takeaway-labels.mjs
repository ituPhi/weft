import { readFile } from "node:fs/promises";

export const labelGuide = await readFile(
  new URL("../prompts/takeaway-labels.md", import.meta.url),
  "utf8",
);

// The classifier needs structured choices; the consolidation model reads the same guide as prose.
export function choicesFor(field) {
  const section = labelGuide
    .split(/^## /m)
    .find((part) => part.startsWith(`${field}\n`));
  if (!section) throw new Error(`Missing label section: ${field}`);
  return section
    .trim()
    .split("\n")
    .slice(1)
    .filter((line) => line.trim())
    .map((line) => {
      const match = /^- (\w+): (.+)$/.exec(line);
      if (!match) throw new Error(`Invalid label definition: ${line}`);
      return { value: match[1], description: match[2] };
    });
}
