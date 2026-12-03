import { spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { intakeEstimate } from "../lib/intake-estimate.mjs";
import { readSession } from "../lib/session-source.mjs";
import { pickSessions } from "./select-sessions.mjs";

const local = fileURLToPath(new URL("../.local/", import.meta.url));
export async function prepareIntake({ project, sessions }, base = local) {
  await mkdir(base, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(base, "intake-"));
  try {
    const manifest = { project, sessions: [] };
    for (const { path, sessionId } of sessions) {
      const { nativeSessionId, cwd, entries } = await readSession(path);
      if (
        cwd !== project ||
        nativeSessionId !== sessionId ||
        !/^[\w-]+$/.test(sessionId)
      )
        throw Error("Session identity changed or invalid; select again.");
      const blocks = entries.flatMap((e) => e.blocks);
      if (!blocks.length) throw Error(`No reviewable blocks in ${sessionId}.`);
      const transcript = `${sessionId}.transcript.json`;
      await writeFile(join(dir, transcript), JSON.stringify(blocks, null, 2), {
        mode: 0o600,
        flag: "wx",
      });
      manifest.sessions.push({ sessionId, path, transcript });
    }
    await writeFile(
      join(dir, "manifest.json"),
      JSON.stringify(manifest, null, 2),
      { mode: 0o600, flag: "wx" },
    );
    return { dir, manifest };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

function menu(header, items) {
  const r = spawnSync(
    "fzf",
    ["--no-sort", "--layout=reverse", `--header=${header}`],
    {
      input: items.join("\n"),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "inherit"],
      env: { ...process.env, FZF_DEFAULT_OPTS: "", FZF_DEFAULT_OPTS_FILE: "" },
    },
  );
  if (r.error) throw r.error;
  if ([1, 130].includes(r.status)) return -1;
  if (r.status !== 0) throw Error("Intake menu failed.");
  return items.indexOf(r.stdout.trimEnd());
}

export async function reviewIntake(batch) {
  const dir = await realpath(batch);
  const manifest = JSON.parse(
    await readFile(join(dir, "manifest.json"), "utf8"),
  );
  const items = manifest.sessions.map(({ sessionId, transcript }) => {
    if (
      !/^[\w-]+$/.test(sessionId) ||
      transcript !== `${sessionId}.transcript.json`
    )
      throw Error("Expected a prepared intake batch.");
    return sessionId;
  });
  for (;;) {
    const n = menu(
      `Review ${items.length} sessions · Enter opens · Esc leaves without processing`,
      [...items, "Finish review and choose whether to process"],
    );
    if (n < 0) return;
    if (n === items.length) {
      const choice = menu(
        `${await intakeEstimate(dir)}\nSend ${items.length} reviewed transcripts to OpenAI? No database import.`,
        ["Back to review", "Approve and process this batch"],
      );
      if (choice < 0) return;
      if (choice === 0) continue;
      const run = spawnSync(
        process.execPath,
        [
          fileURLToPath(new URL("./weft.mjs", import.meta.url)),
          "process",
          dir,
          "--approve",
        ],
        { stdio: "inherit" },
      );
      if (run.error) throw run.error;
      if (run.status !== 0)
        throw Error("Processing stopped. No automatic retry.");
      const next = menu(
        "Processing complete · Import is separate · No database changes",
        [
          "Finish",
          "Set up Pi in the selected project (query tool + memory skill)",
        ],
      );
      if (next === 1) {
        const { setupPi } = await import("./setup-pi.mjs");
        console.log(`Target project: ${manifest.project}`);
        if (
          menu(`Install query-only Pi settings in ${manifest.project}?`, [
            "Cancel",
            "Install in this project",
          ]) === 1
        )
          await setupPi(manifest.project);
      }
      return;
    }
    const path = join(dir, manifest.sessions[n].transcript);
    if ((await realpath(path)) !== path)
      throw Error("Expected a local transcript, not a symlink.");
    const pager = spawnSync("more", [], {
      input: await readFile(path, "utf8"),
      stdio: ["pipe", "inherit", "inherit"],
      env: { ...process.env, MORE: "", PAGERSECURE: "1" },
    });
    if (pager.error) console.log(`Open the prepared file locally: ${path}`);
  }
}

export async function intake(target) {
  for (;;) {
    const selection = await pickSessions(target);
    if (!selection) return;
    const next = menu(
      `${selection.sessions.length} selected · Local review only · Esc exits`,
      ["Prepare for local review", "Back to selection (choose again)"],
    );
    if (next < 0) return;
    if (next === 1) continue;
    const { dir } = await prepareIntake(selection);
    console.log(`Private review files: ${dir}\nNothing uploaded or imported.`);
    return reviewIntake(dir);
  }
}
