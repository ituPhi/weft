import { replayReviewedTurns } from "./decision-replay.mjs";
import { classifyEntrySignals } from "./entry-signals.mjs";

const previousTurnCount = 2;
const binding = {
  mode: "signals",
  classifier: "entry-signals",
  // Bump when the classifier model, prompts, or output contract change.
  classifierVersion: "1",
  previousTurnCount,
};

function turnIdentity(review, index) {
  const turn = review.turns[index];
  return {
    sessionId: review.sessionId,
    turnId: turn.id,
    entryIds: [...new Set(turn.entries.map(({ id }) => id))],
  };
}

export function replaySignals(
  reviewPath,
  runDir,
  { apiKey, request, classify = classifyEntrySignals } = {},
) {
  return replayReviewedTurns(reviewPath, runDir, {
    binding,
    async processTurn(review, index) {
      // On resume, context still comes from the bound review, not prior output.
      const context = {
        currentTurn: review.turns[index],
        previousTurns: review.turns.slice(
          Math.max(0, index - previousTurnCount),
          index,
        ),
      };
      const { standalone, comparisons, edges } = await classify(context, {
        apiKey,
        request,
      });
      return {
        ...turnIdentity(review, index),
        standalone,
        comparisons,
        edges,
      };
    },
    validOutcome(outcome, review, index) {
      const { sessionId, turnId, entryIds } = turnIdentity(review, index);
      return (
        outcome?.sessionId === sessionId &&
        outcome.turnId === turnId &&
        [
          outcome.entryIds,
          outcome.standalone,
          outcome.comparisons,
          outcome.edges,
        ].every(Array.isArray) &&
        outcome.entryIds.length === entryIds.length &&
        entryIds.every((id, position) => outcome.entryIds[position] === id)
      );
    },
  });
}
