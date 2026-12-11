// Synthetic probe: task-aware routing is experimental, not the production selector.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { assertHostedOnly } from "../../lib/model-config.mjs";

await assertHostedOnly("Task routing benchmark");
const base = resolve(".local/task-routing-v10"),
  run = join(base, "run");
await mkdir(base, { mode: 0o700 });
await mkdir(run);
const notes = {
  A: "Juniper R1, visitor intake: before we promise people can carry on tomorrow, has anyone checked what happens to their half-filled application after quitting the browser without an account?",
  B: "Juniper R1 QA: signed into an existing account, entered the first two fields, closed every window, and found both values still present after opening it again.",
  C: "Juniper R1 release copy deck, visitor intake: the shipped primary action on the return screen now reads “Pick up where you left off”; it previously read “Recover draft”. No behavior check was part of the copy review.",
  D: "Juniper R1 usability proposal: rename the return-screen action “Continue application”. This wording has not shipped.",
  E: "Juniper R1 visitor intake, launch build: in a fresh profile without logging in, I typed Cedar into the first field, quit the browser, relaunched, and saw Cedar in that field.",
  F: "Juniper R1 design review: the guest recovery screen rendered correctly in the mock-up. The reviewer did not enter data or restart the browser.",
};
const tasks = [
  [
    "What observation can I cite before telling a walk-in they won’t have to start over?",
    "E",
  ],
  [
    "I’m updating the R1 visitor help screenshot. Which note tells me what text should appear on the return-screen action in the released build?",
    "C",
  ],
];
const ids = Object.keys(notes).slice(1);
const sessions = [];
for (const [id, text] of Object.entries(notes)) {
  const transcript = `${id}.json`;
  await writeFile(
    join(base, transcript),
    JSON.stringify([{ id: "turn", role: "user", text }]),
  );
  sessions.push({ sessionId: id, transcript });
  await mkdir(join(run, id));
  await writeFile(
    join(run, id, "classified.json"),
    JSON.stringify({
      takeaways: [
        {
          text,
          evidence: ["turn"],
          entities: ["Juniper R1"],
          openQuestions: [],
        },
      ],
    }),
  );
}
await writeFile(join(base, "manifest.json"), JSON.stringify({ sessions }));
const outcomes = [];
for (const order of [ids, [...ids].reverse()])
  for (const [task, expected] of tasks) {
    const body = {
      model: "gpt-6-luna",
      input: JSON.stringify({
        task,
        start: notes.A,
        candidates: order.map((id) => ({ id, note: notes[id] })),
      }),
      questions: [
        {
          name: "next",
          type: "choice",
          instructions:
            "Which single memory should you open next to help with the current task? Consider scope and evidence. Choose none if none helps.",
          choices: [
            ...order.map((value) => ({
              value,
              description: `Memory ${value}`,
            })),
            { value: "none", description: "No useful lead" },
          ],
        },
      ],
    };
    const res = await fetch("https://api.openai.com/v1/decisions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw Error(`HTTP ${res.status}`);
    const choice = (await res.json()).answers[0].choice;
    outcomes.push({ task, order, expected, choice });
  }
await writeFile(join(base, "routing.json"), JSON.stringify(outcomes, null, 2));
console.log(outcomes.map((o) => [o.expected, o.choice]));
const cases = join(base, "cases.json");
await writeFile(cases, JSON.stringify(["C", "E"].map((x) => ["A", 1, x, 1])));
execFileSync(
  process.execPath,
  [
    "--env-file-if-exists=.env",
    "scripts/test-session-relationships.mjs",
    run,
    cases,
  ],
  { stdio: "inherit" },
);
const { readFile } = await import("node:fs/promises");
const { checks } = JSON.parse(await readFile(join(run, "relationships.json")));
assert.deepEqual(
  checks.map((c) => c.relation),
  ["no_supported_link", "answers_open_question"],
);
assert.ok(outcomes.every((o) => o.choice === o.expected));
