import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export const approvedInputDigestEnv = "WEFT_APPROVED_INPUT_SHA256";

export function approvedInputDigest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function readApprovedInput(path) {
  const bytes = await readFile(path);
  const expected = process.env[approvedInputDigestEnv];
  if (expected !== undefined && approvedInputDigest(bytes) !== expected) {
    throw new Error("Approved transcript snapshot digest mismatch.");
  }
  return bytes.toString("utf8");
}
