// Inspect a completed classifier experiment without calling any model.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
const [root] = process.argv.slice(2);
if (!root)
  throw new Error(
    "Usage: node tests/decision-fixtures/compare.mjs <experiment-directory>",
  );
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
for (const variant of ["labeled", "unlabeled", "missing"]) {
  const dir = join(root, `${variant}-decisions`);
  const { model, promptVersion } = await json(join(dir, "run.json"));
  const { candidates, opened } = await json(join(dir, "turn-000001.json"));
  const review = await json(join(root, `${variant}.review.json`));
  console.log(`${variant} (${model}, ${promptVersion})`);
  for (const [label, items] of [
    ["Propose", candidates],
    ["Wait", opened],
  ]) {
    for (const { text, evidence } of items) {
      const sources = review.turns[0].entries.filter((e) =>
        evidence.includes(e.id),
      );
      console.log(
        `  ${label}: ${text} [${sources.map((e) => `${e.role}:${e.id}`).join(", ")}]`,
      );
    }
  }
  if (!candidates.length && !opened.length) console.log("  Skip");
}
