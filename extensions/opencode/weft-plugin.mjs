import { tool } from "@opencode-ai/plugin/tool";
import {
  runMemoryQuery,
  semanticSearchStatus,
} from "../../lib/memory-query.mjs";

// Query-only integration: no capture or writes.
export default async function weftPlugin() {
  return {
    "experimental.chat.system.transform": async (_input, { system }) => {
      system.push(
        semanticSearchStatus(),
        "For questions about prior project work or decisions, load the weft-memory skill. If skill loading is unavailable, call weft_query({}) for guidance.",
      );
    },
    tool: {
      weft_query: tool({
        description:
          "Read this Git repository’s Weft memory for prior work. The checkout selects the memory database. Do not guess a Session.project filter. For keyword lookups, takeaway text is stored in Takeaway.text and source messages in Entry.text. Pass cypher for one local read-only MATCH, query for semantic search when available (sends the question to OpenAI), or evidenceFor for cited excerpts by takeaway ID. Load the weft-memory skill or call weft_query({}) for the graph schema, other query options, and citation examples. Read the evidence before citing it. No capture.",
        args: {
          cypher: tool.schema.string().optional(),
          query: tool.schema.string().optional(),
          evidenceFor: tool.schema
            .array(tool.schema.string().min(1))
            .min(1)
            .max(5)
            .optional(),
        },
        async execute(args, context) {
          const result = await runMemoryQuery(args, context.directory, {
            repoOnly: true,
          });
          return typeof result === "string" ? result : JSON.stringify(result);
        },
      }),
    },
  };
}
