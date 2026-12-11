import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAIDecider } from "../lib/decision-replay.mjs";
import { processDecisionTurn } from "../lib/memory-decision.mjs";
import "./fixtures/isolated-model-config.mjs";

test("wrapping a requirement cannot split a proposal or discard its ending", async () => {
  const words = [
    "Keep the existing behavior.",
    "First prove it on the original case.",
    "Retain all citations.",
  ];
  for (const separator of [" ", "\n", "\n\n"]) {
    const text = `${"Background. ".repeat(200)}${words.join(separator)}`;
    const review = {
      version: 1,
      project: "/synthetic",
      sessionId: "demo",
      leafId: "requirement",
      turns: [
        { id: "turn", entries: [{ role: "user", id: "requirement", text }] },
      ],
    };
    let votes = 0;
    const decide = createOpenAIDecider("offline", async (_url, options) => {
      const body = JSON.parse(options.body);
      votes += body.questions.length;
      return {
        ok: true,
        json: async () => ({
          answers: body.questions.map((q) => ({
            name: q.name,
            type: "choice",
            choice: "propose",
          })),
        }),
      };
    });
    const result = await processDecisionTurn(review, 0, [], decide);
    assert.equal(votes, 1);
    assert.deepEqual(result.candidates, [{ text, evidence: ["requirement"] }]);
  }
});
