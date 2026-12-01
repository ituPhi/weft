import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, open, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { prepareDecisionReview } from "./decision-review.mjs";
import { resolveRepoMemory } from "./repo-memory.mjs";

export async function enqueueLiveTurn({
  path,
  leafId,
  turnId,
  sessionId,
  cwd,
}) {
  const { project } = await resolveRepoMemory(cwd);
  const review = await prepareDecisionReview(path, leafId);
  const currentTurn = review.turns.at(-1);
  // Preparation omits incomplete turns. Never fall back to an earlier one.
  if (review.sessionId !== sessionId || currentTurn?.id !== turnId) return;

  const packet = {
    version: 1,
    project,
    sessionId,
    cwd,
    context: { currentTurn, previousTurns: review.turns.slice(-3, -1) },
  };
  const inbox = join(project, "weft", "inbox");
  await mkdir(inbox, { recursive: true, mode: 0o700 });
  if ((await realpath(inbox)) !== inbox) {
    throw new Error("Weft inbox must stay inside the Git common directory.");
  }

  const key = createHash("sha256")
    .update(JSON.stringify([sessionId, turnId]))
    .digest("hex");
  const destination = join(inbox, `${key}.json`);
  const temp = join(inbox, `.pending-${randomUUID()}`);
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(`${JSON.stringify(packet)}\n`);
    } finally {
      await file.close();
    }
    // Publish only a complete file, without replacing an existing packet.
    try {
      await link(temp, destination);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  } finally {
    await unlink(temp);
  }
}
