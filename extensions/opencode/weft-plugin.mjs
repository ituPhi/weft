import { tool } from "@opencode-ai/plugin/tool";
import { runMemoryQuery } from "../../lib/memory-query.mjs";

// OpenCode plugin: only register a tool. No session events, writes or uploads.
export default async function weftPlugin() {
  return {
    tool: {
      weft_query: tool({
        description:
          "Read this Git repository’s Weft memory for prior work. Pass cypher for one local read-only MATCH, evidenceFor for cited excerpts by takeaway ID, or {} for the memory guide. Read the evidence before citing it. No semantic search or capture.",
        args: {
          cypher: tool.schema.string().optional(),
          evidenceFor: tool.schema
            .array(tool.schema.string().min(1))
            .min(1)
            .max(5)
            .optional(),
        },
        async execute(args, context) {
          const result = await runMemoryQuery(args, context.directory, {
            localOnly: true,
          });
          return typeof result === "string" ? result : JSON.stringify(result);
        },
      }),
    },
  };
}
