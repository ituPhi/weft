import { lstat, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { judgeTakeawayRelation } from "../lib/judge-takeaway-relation.mjs";
import { assertHostedOnly } from "../lib/model-config.mjs";
import { evidenceWindow } from "../lib/nominate-cross-links.mjs";

async function readJson(path) {
  if (!(await lstat(path)).isFile())
    throw new Error(`Expected a regular file: ${path}`);
  return JSON.parse(await readFile(path, "utf8"));
}

function endpoint(id, text, evidence) {
  const sessionId =
    typeof id === "string" && /^([\w-]+)\/takeaway-[1-9]\d*$/.exec(id)?.[1];
  const window = evidenceWindow(evidence);
  if (!sessionId || !window || typeof text !== "string" || !text.trim()) {
    throw new Error("Malformed cross-link candidate endpoint.");
  }
  return {
    sessionId,
    ...window,
    payload: {
      ref: id,
      text,
      evidence: evidence.map(({ entryId, text, role, timestamp }) => ({
        entryId,
        text,
        role,
        timestamp,
      })),
    },
  };
}

async function main() {
  const [arg, approval, ...extra] = process.argv.slice(2);
  if (!arg || approval !== "--approve" || extra.length) {
    throw new Error(
      "Usage: node scripts/judge-cross-links.mjs <run-directory> --approve (after reviewing all takeaway and cited evidence text in cross-link-candidates.json for upload to Luna)",
    );
  }
  const run = resolve(arg);
  const output = join(run, "cross-links.json");
  if (
    await lstat(output).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    })
  )
    throw new Error("Cross-links already judged.");
  if (!(await lstat(join(run, "relationships.json"))).isFile()) {
    throw new Error(
      "Complete the within-run judgments before judging cross-links.",
    );
  }
  const manifest = await readJson(join(dirname(run), "manifest.json"));
  const { project, candidates } = await readJson(
    join(run, "cross-link-candidates.json"),
  );
  if (
    typeof project !== "string" ||
    !project.trim() ||
    project !== manifest.project ||
    !Array.isArray(candidates)
  ) {
    throw new Error("Malformed cross-link candidates for this project.");
  }
  const current = new Set(manifest.sessions.map(({ sessionId }) => sessionId));
  const seen = new Set();
  const perTakeaway = new Map();
  // Read and validate the whole reviewed packet once before uploading any of it.
  const pairs = candidates.map(
    ({ fromId, toId, fromText, toText, fromEvidence, toEvidence }) => {
      const from = endpoint(fromId, fromText, fromEvidence);
      const to = endpoint(toId, toText, toEvidence);
      const fromNew = current.has(from.sessionId);
      const toNew = current.has(to.sessionId);
      const key = JSON.stringify([fromId, toId]);
      const newId = fromNew ? fromId : toId;
      const count = (perTakeaway.get(newId) ?? 0) + 1;
      if (
        fromNew === toNew ||
        to.end >= from.start ||
        seen.has(key) ||
        count > 3
      ) {
        throw new Error(
          "Cross-link candidates violate project run, chronology or nomination constraints.",
        );
      }
      seen.add(key);
      perTakeaway.set(newId, count);
      return { A: to.payload, B: from.payload };
    },
  );
  if (pairs.length && !process.env.OPENAI_API_KEY)
    throw new Error("Set OPENAI_API_KEY before judging cross-links.");
  const plan = pairs.length
    ? assertHostedOnly("Takeaway relationship judgments")
    : undefined;
  const checks = [];
  for (const { A, B } of pairs) {
    const { relation, probabilities } = await judgeTakeawayRelation(A, B, plan);
    checks.push({
      fromId: B.ref,
      toId: A.ref,
      fromText: B.text,
      toText: A.text,
      fromEvidence: B.evidence,
      toEvidence: A.evidence,
      relation,
      probabilities,
    });
  }
  await writeFile(output, `${JSON.stringify({ project, checks }, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  console.log(
    `${output}: ${checks.length} judgments. Review before importing separately.`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
