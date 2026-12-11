import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

// Exercise built-in defaults without reading the user's Weft configuration.
// Subprocesses inherit this directory unless the test supplies its own profile.
const configHome = mkdtempSync(join(tmpdir(), "weft-test-config-"));
const previous = process.env.XDG_CONFIG_HOME;
process.env.XDG_CONFIG_HOME = configHome;

after(() => {
  if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = previous;
  rmSync(configHome, { recursive: true, force: true });
});
