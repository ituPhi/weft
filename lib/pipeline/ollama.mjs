import { localOllama } from "../ollama-local.mjs";

const outputTokens = 1024;
// Leave room for the model's chat template as well as its full output budget.
const templateTokens = 512;

function localInference(plan) {
  const { model, contextTokens } = plan.inference;
  const client = localOllama(plan.endpoint, model, "inference");
  if (
    !Number.isSafeInteger(contextTokens) ||
    contextTokens <= outputTokens + templateTokens
  )
    throw new Error("Ollama inference context is too small or invalid.");
  return { client, contextTokens };
}

export async function pinOllamaInference(plan) {
  return localInference(plan).client.verify(plan.inferenceDigest);
}

export async function ollamaJson(plan, instructions, input, schema) {
  const { client, contextTokens } = localInference(plan);
  // Ollama can discard input to make a prompt fit. Budget conservatively using
  // UTF-8 bytes before sending any evidence; do not split or trim cited text.
  if (
    Buffer.byteLength(instructions) +
      Buffer.byteLength(input) +
      outputTokens +
      templateTokens >
    contextTokens
  )
    throw new Error(
      "Ollama input may exceed the inference context; refusing truncation.",
    );
  const digest = await client.verify(plan.inferenceDigest);
  const result = await client.chat({
    messages: [
      { role: "system", content: instructions },
      { role: "user", content: input },
    ],
    format: schema,
    think: false,
    stream: false,
    truncate: false,
    options: {
      num_ctx: contextTokens,
      num_predict: outputTokens,
      temperature: 0,
    },
  });
  if (
    !client.matchesModel(result?.model) ||
    result.done !== true ||
    result.done_reason !== "stop" ||
    !Number.isSafeInteger(result.prompt_eval_count) ||
    result.prompt_eval_count <= 0 ||
    !Number.isSafeInteger(result.eval_count) ||
    result.eval_count <= 0 ||
    result.prompt_eval_count + result.eval_count >= contextTokens ||
    result.eval_count >= outputTokens
  )
    throw new Error("Ollama inference did not complete without truncation.");
  if (
    typeof result.message?.content !== "string" ||
    !result.message.content.trim()
  )
    throw new Error("Ollama returned no JSON content.");
  await client.requireUnchanged(digest);
  return JSON.parse(result.message.content);
}
