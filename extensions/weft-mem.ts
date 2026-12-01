import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import { enqueueLiveTurn } from "../lib/live-inbox.mjs";
import {
  evidenceWeft,
  memoryForCwd,
  queryWeft,
  searchWeft,
} from "./weft-query.mjs";

const endpoint = "http://127.0.0.1:3847/messages";

export default function weftMem(pi: ExtensionAPI) {
  const skill = fileURLToPath(
    new URL("./skills/weft-memory/SKILL.md", import.meta.url),
  );
  pi.on("resources_discover", () => ({ skillPaths: [skill] }));
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.promptGuidelines.push(
      `Weft semantic search is ${process.env.WEFT_SEMANTIC_SEARCH === "1" ? "enabled" : "disabled"} in this session.`,
      "For prior project work, read the weft-memory skill before querying Weft (call weft_query({}) if file reading is unavailable); only cite evidence you actually read.",
    );
  });
  pi.registerTool({
    name: "weft_query",
    label: "Query Weft memory",
    exposure: "codemode",
    description:
      "Pass cypher for a local read-only MATCH, query for opt-in semantic search (sends the question to OpenAI), evidenceFor for local project-scoped citations by takeaway ID, or no arguments for the memory skill.",
    parameters: Type.Object({
      cypher: Type.Optional(Type.String()),
      query: Type.Optional(Type.String()),
      evidenceFor: Type.Optional(
        Type.Array(Type.String({ minLength: 1 }), { minItems: 1, maxItems: 5 }),
      ),
    }),
    async execute(_id, { cypher, query, evidenceFor }, _signal, _update, ctx) {
      if (
        [cypher, query, evidenceFor].filter((value) => value !== undefined)
          .length > 1
      )
        throw new Error("Choose one mode: query, evidenceFor, or cypher.");
      if (
        query === undefined &&
        cypher === undefined &&
        evidenceFor === undefined
      )
        return {
          content: [
            {
              type: "text",
              text: `Semantic search is ${process.env.WEFT_SEMANTIC_SEARCH === "1" ? "enabled" : "disabled"} in this session.\n\n${await readFile(skill, "utf8")}`,
            },
          ],
          details: {},
        };
      const cwd = ctx.cwd ?? ctx.sessionManager.getCwd();
      const result =
        evidenceFor !== undefined
          ? await evidenceWeft(evidenceFor, cwd)
          : query !== undefined
            ? await searchWeft(query, cwd)
            : await queryWeft(cypher, cwd);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        details: result,
      };
    },
  });
  if (process.env.WEFT_CAPTURE === "0") return;
  if (process.env.WEFT_LIVE_CAPTURE === "1") {
    if (process.env.WEFT_DB_PATH) return;

    let start:
      | { path: string; sessionId: string; entryCount: number }
      | undefined;
    pi.on("agent_start", (_event, ctx) => {
      const session = ctx.sessionManager;
      const path = session.getSessionFile();
      start = path
        ? {
            path,
            sessionId: session.getSessionId(),
            entryCount: session.getEntries().length,
          }
        : undefined;
    });
    pi.on("agent_end", (_event, ctx) => {
      const run = start;
      start = undefined;
      if (!run) return;

      const session = ctx.sessionManager;
      const leafId = session.getLeafId();
      if (
        !leafId ||
        session.getSessionFile() !== run.path ||
        session.getSessionId() !== run.sessionId
      )
        return;

      const branch = session.getBranch(leafId);
      const tail = branch.findLast(
        (entry) =>
          entry.type === "message" &&
          ["user", "assistant", "toolResult"].includes(entry.message.role),
      );
      if (
        tail?.type !== "message" ||
        tail.message.role !== "assistant" ||
        tail.message.stopReason !== "stop" ||
        tail.message.content.some((block) => block.type === "toolCall") ||
        !session
          .getEntries()
          .slice(run.entryCount)
          .some(({ id }) => id === tail.id)
      )
        return;

      const turn = branch.findLast(
        (entry) => entry.type === "message" && entry.message.role === "user",
      );
      if (!turn) return;
      void enqueueLiveTurn({
        path: run.path,
        sessionId: run.sessionId,
        leafId,
        turnId: turn.id,
        cwd: session.getCwd(),
      }).catch(() => {
        if (ctx.hasUI)
          ctx.ui.notify("Weft could not queue this turn locally.", "warning");
      });
    });
    return;
  }
  let seen = 0;

  pi.on("session_start", (_event, ctx) => {
    seen = ctx.sessionManager.getEntries().length;
  });

  pi.on("agent_end", async (_event, ctx) => {
    const session = ctx.sessionManager;
    const entries = session.getEntries();
    const fresh = entries.slice(seen);
    seen = entries.length;
    if (!session.getSessionFile() || !fresh.length) return;

    const cwd = session.getCwd();
    let memory: Awaited<ReturnType<typeof memoryForCwd>>;
    try {
      memory = await memoryForCwd(ctx.cwd ?? cwd);
    } catch (error) {
      if (ctx.hasUI)
        ctx.ui.notify(
          `Weft capture skipped: ${error instanceof Error ? error.message : String(error)}`,
          "warning",
        );
      return;
    }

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
        project: memory.project,
        cwd,
        repository: memory.repository,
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
