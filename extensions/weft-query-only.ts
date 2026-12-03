// Permanent project installs expose only queries and the bundled memory skill.
// Capture hooks are never registered, regardless of environment settings.
export { registerMemoryQueries as default } from "./weft-mem.ts";
