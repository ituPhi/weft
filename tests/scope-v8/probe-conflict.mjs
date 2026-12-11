// Replay the direct assertion pair using a narrower question, not a new extraction.
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { assertHostedOnly } from "../../lib/model-config.mjs";

await assertHostedOnly("Scope conflict benchmark");
const base = ".local/scope-v8/judge-attribution/direct";
const json = async (path) =>
  JSON.parse(await readFile(`${base}/${path}`, "utf8"));
async function endpoint(id) {
  const [claim] = (await json(`run/${id}/classified.json`)).takeaways;
  const evidence = (await json(`${id}.transcript.json`)).filter((t) =>
    claim.evidence.includes(t.id),
  );
  return {
    ref: `${id}/takeaway-1`,
    text: claim.text,
    entities: claim.entities,
    openQuestions: claim.openQuestions,
    evidence,
  };
}
const input = JSON.stringify({
  A: await endpoint("B"),
  B: await endpoint("F"),
});
const question = {
  name: "conflict",
  type: "choice",
  instructions:
    "Based on the cited turns, do the two stated retention periods conflict for the same drafts?",
  choices: [
    { value: "yes", description: "Conflicting periods for the same drafts." },
    { value: "no", description: "Compatible periods, or different drafts." },
    { value: "unclear", description: "Insufficient evidence to decide." },
  ],
};
const out = ".local/scope-v8/judge-conflict";
await mkdir(out);
for (let i = 1; i <= 3; i++) {
  const response = await fetch("https://api.openai.com/v1/decisions", {
    method: "POST",
    headers: {
      authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: "gpt-6-luna", input, questions: [question] }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw Error(`Decision HTTP ${response.status}`);
  const { answers } = await response.json();
  await writeFile(`${out}/${i}.json`, JSON.stringify(answers));
  console.log(i, answers[0].choice);
}
