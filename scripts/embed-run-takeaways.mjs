import {
  link,
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

async function readJson(path, optional = false) {
  const stat = await lstat(path).catch((error) => {
    if (optional && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!stat && optional) return undefined;
  if (!stat.isFile()) throw new Error(`Expected a regular file: ${path}`);
  return JSON.parse(await readFile(path, "utf8"));
}

async function requireDirectory(path) {
  if (!(await lstat(path)).isDirectory() || (await realpath(path)) !== path) {
    throw new Error(`Expected a non-symlink directory: ${path}`);
  }
}

async function readTexts(directory) {
  await requireDirectory(directory);
  const resultPath = join(directory, "result.json");
  const result = await readJson(resultPath);
  if (
    !Array.isArray(result?.takeaways) ||
    result.takeaways.some(
      (item) => typeof item?.text !== "string" || !item.text.trim(),
    )
  ) {
    throw new Error(`Expected takeaway texts in ${resultPath}`);
  }
  return result.takeaways.map(({ text }) => text);
}

async function main() {
  const [runArg, approval, ...extra] = process.argv.slice(2);
  if (!runArg || approval !== "--approve" || extra.length) {
    throw new Error(
      "Usage: node scripts/embed-run-takeaways.mjs <run-directory> --approve (after reviewing the result.json takeaway texts for upload)",
    );
  }
  if (runArg.split(/[\\/]/).includes("..")) {
    throw new Error("Run path must not contain parent traversal.");
  }
  const run = resolve(runArg);
  await requireDirectory(run);
  const manifest = await readJson(join(dirname(run), "manifest.json"));
  if (!Array.isArray(manifest?.sessions) || !manifest.sessions.length) {
    throw new Error("Expected at least one manifest session.");
  }
  const { generateTakeawayEmbeddings, validateTakeawayEmbedding } =
    await import("../dist/takeaway-search.js");
  const seen = new Set();
  const pending = [];
  // Preflight every manifest session before sending any text to the provider.
  for (const session of manifest.sessions) {
    const id = session?.sessionId;
    if (typeof id !== "string" || !/^[\w-]+$/.test(id) || seen.has(id)) {
      throw new Error("Invalid or duplicate manifest session ID.");
    }
    seen.add(id);
    const directory = join(run, id);
    const texts = await readTexts(directory);
    const path = join(directory, "embeddings.json");
    const existing = await readJson(path, true);
    if (existing === undefined) {
      pending.push({ directory, path, texts });
      continue;
    }
    try {
      if (
        !Array.isArray(existing?.embeddings) ||
        existing.embeddings.length !== texts.length
      ) {
        throw new Error("Expected one embedding per takeaway.");
      }
      for (const [index, text] of texts.entries()) {
        validateTakeawayEmbedding(text, existing.embeddings[index]);
      }
    } catch (error) {
      throw new Error(`${path}: ${error.message}`, { cause: error });
    }
  }

  for (const { directory, path, texts } of pending) {
    const embeddings = await generateTakeawayEmbeddings(texts);
    const current = await readTexts(directory);
    if (
      current.length !== texts.length ||
      current.some((text, index) => text !== texts[index])
    ) {
      throw new Error(`Takeaway texts changed during embedding: ${directory}`);
    }
    // Publish the complete file atomically without replacing any existing file.
    const temp = await mkdtemp(join(directory, ".embeddings-"));
    try {
      const staged = join(temp, "embeddings.json");
      await writeFile(staged, `${JSON.stringify({ embeddings })}\n`, {
        flag: "wx",
        mode: 0o600,
      });
      await link(staged, path);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }
  console.log(
    `Wrote embeddings for ${pending.length} of ${seen.size} manifest sessions.`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
