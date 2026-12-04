import { setTimeout as sleep } from "node:timers/promises";

// Retry only explicit service-unavailable responses, never ambiguous transport failures.
export async function fetchDecision(
  options,
  { send = fetch, wait = sleep } = {},
) {
  for (let attempt = 0; ; attempt++) {
    const response = await send("https://api.openai.com/v1/decisions", {
      ...options,
      signal: AbortSignal.timeout(60000),
    });
    if (response.status !== 503 || attempt === 2) return response;
    const after = response.headers?.get("retry-after");
    const requested =
      after &&
      (/^\d+$/.test(after)
        ? Number(after) * 1000
        : Date.parse(after) - Date.now());
    const delay = Math.max(1000 * 2 ** attempt, requested || 0);
    if (delay > 60000) return response; // Don't retry earlier than the provider permits.
    await response.body?.cancel();
    console.error(
      `Decisions HTTP 503 · retry ${attempt + 1}/2 in ${Math.ceil(delay / 1000)}s`,
    );
    await wait(delay);
  }
}
