import {
  createOpenAIDecider,
  decisionModel,
  decisionPromptVersion,
  replayDecisions,
  writeNewDecisionJson,
} from "../lib/decision-replay.mjs";
import { prepareDecisionReview } from "../lib/decision-review.mjs";
import { replaySignals } from "../lib/signal-replay.mjs";

const [command, source, destination, option, ...extra] = process.argv.slice(2);
try {
  if (
    source &&
    destination &&
    !extra.length &&
    command === "prepare" &&
    option !== "--approve"
  ) {
    const review = await prepareDecisionReview(source, option);
    await writeNewDecisionJson(destination, review);
    console.log(`Review ${destination} before approving a run.`);
  } else if (
    source &&
    destination &&
    !extra.length &&
    (command === "run" || command === "signals") &&
    option === "--approve"
  ) {
    const apiKey = process.env.OPENAI_API_KEY;
    const outcomes =
      command === "signals"
        ? await replaySignals(source, destination, { apiKey })
        : await replayDecisions(source, destination, {
            model: decisionModel,
            promptVersion: decisionPromptVersion,
            decide: createOpenAIDecider(apiKey),
          });
    console.log(`${outcomes.length} turn outcomes in ${destination}`);
  } else {
    throw new Error(`Usage:
  node scripts/replay-memory-decisions.mjs prepare <session.jsonl> <review.json> [leafId]
  node scripts/replay-memory-decisions.mjs run <review.json> <run-dir> --approve
  node scripts/replay-memory-decisions.mjs signals <review.json> <run-dir> --approve`);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
