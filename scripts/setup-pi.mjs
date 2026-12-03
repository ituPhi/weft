import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";

// Never replace an existing Pi configuration or change global agent settings.
export async function setupPi(target) {
  const project = await realpath(target);
  const dir = join(project, ".pi");
  const extension = relative(
    dir,
    fileURLToPath(new URL("../extensions/weft-query-only.ts", import.meta.url)),
  );
  const config = `${JSON.stringify(
    { extensions: [extension], defaultTools: ["+codemode"] },
    null,
    2,
  )}\n`;
  const path = join(dir, "settings.json");
  await mkdir(dir, { recursive: true });
  if ((await realpath(dir)) !== dir)
    throw Error("Refusing to write through a symlinked .pi directory.");
  try {
    await writeFile(path, config, { flag: "wx", mode: 0o600 });
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
    if (
      !isDeepStrictEqual(
        JSON.parse(await readFile(path, "utf8")),
        JSON.parse(config),
      )
    )
      throw Error(
        `Existing ${path} left unchanged. Merge the needed extension and tool entries manually:\n${config}`,
      );
  }
  console.log(
    `Pi project setup ready: ${path}\nUse /reload in trusted Pi or start Pi from ${project}. The extension registers weft_query and the weft-memory skill; capture is not installed.\nVerify in Pi codemode: text(await tools.weft_query({cypher: "MATCH (t:Takeaway) RETURN count(t) AS n"})). Zero is valid. By default this reads the initialized repo database, not a trial DB.`,
  );
}
