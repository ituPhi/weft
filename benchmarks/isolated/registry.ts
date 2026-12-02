import { writeFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function registry(pi: ExtensionAPI) {
  function verify() {
    try {
      const tools = [...pi.getActiveTools()].sort();
      if (tools.join(",") !== process.env.EXPECTED_TOOLS) {
        throw new Error(`unexpected Pi active tools: ${tools.join(",")}`);
      }
      if (process.env.WEFT_SEMANTIC_SEARCH === "1") {
        const query = pi
          .getAllTools()
          .find(({ name }) => name === "weft_query");
        if (!query?.parameters.properties?.query) {
          throw new Error(
            "Selected Pi extension does not expose semantic query",
          );
        }
      }
      const registryFile = process.env.REGISTRY_FILE;
      if (!registryFile) throw new Error("Missing registry output path");
      writeFileSync(registryFile, `${JSON.stringify(tools)}\n`);
    } catch (error) {
      // Pi may catch extension errors and continue. Fail closed before any turn.
      console.error(error);
      process.exit(1);
    }
  }
  pi.on("session_start", verify);
  pi.on("before_agent_start", verify);
}
