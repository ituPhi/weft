import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { queryWeft } from "./weft-query.mjs";

const endpoint = "http://127.0.0.1:3847/messages";

export default function weftMem(pi: ExtensionAPI) {
  const skill = fileURLToPath(
    new URL("./skills/weft-memory/SKILL.md", import.meta.url),
  );
  pi.on("resources_discover", () => ({ skillPaths: [skill] }));
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.promptGuidelines.push(
      "For prior project work, read the weft-memory skill before querying Weft (call weft_query({}) if file reading is unavailable); only cite evidence you actually read.",
    );
  });
  pi.registerTool({
    name: "weft_query",
    label: "Query Weft memory",
    exposure: "codemode",
    description:
      "Read local project memory with one Cypher MATCH query. Omit cypher to read the bundled weft-memory Markdown skill without filesystem access.",
    parameters: Type.Object({ cypher: Type.Optional(Type.String()) }),
    async execute(_id, { cypher }) {
      if (cypher === undefined)
        return {
          content: [{ type: "text", text: await readFile(skill, "utf8") }],
          details: {},
        };
      const result = await queryWeft(cypher);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  });
  if (process.env.WEFT_CAPTURE === "0") return;
  let seen = 0;

  pi.on("session_start", (_event, ctx) => {
    seen = ctx.sessionManager.getEntries().length;
  });

  pi.on("agent_end", (_event, ctx) => {
    const session = ctx.sessionManager;
    const entries = session.getEntries();
    const fresh = entries.slice(seen);
    seen = entries.length;
    if (!session.getSessionFile()) return;

    for (const entry of fresh) {
      if (entry.type !== "message") continue;
      const { message: sessionMessage } = entry;
      if (sessionMessage.role !== "user" && sessionMessage.role !== "assistant")
        continue;
      const { role, content } = sessionMessage;

      const text =
        typeof content === "string"
          ? content
          : content
              .flatMap((block) => (block.type === "text" ? [block.text] : []))
              .join("\n");
      if (!text.trim()) continue;

      const message = {
        sessionId: session.getSessionId(),
        entryId: entry.id,
        project: session.getCwd(),
        role,
        timestamp: entry.timestamp,
        text,
      };
      void fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(message),
        signal: AbortSignal.timeout(3000),
      })
        .then(async (response) => {
          await response.body?.cancel();
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
        })
        .catch(() => {
          if (ctx.hasUI)
            ctx.ui.notify(
              "Weft could not store a message. This version does not retry.",
              "warning",
            );
        });
    }
  });
}
