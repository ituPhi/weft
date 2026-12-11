import { join } from "node:path";
import { processingPlan } from "./process-reviewed.mjs";
import { processReviewedBatch } from "../lib/pipeline/process-batch.mjs";

async function main() {
  const [manifestPath, runDirectory, approval, flag, linkAgainst, ...extra] =
    process.argv.slice(2);
  if (
    !manifestPath ||
    !runDirectory ||
    approval !== "--approve" ||
    extra.length ||
    (flag !== undefined &&
      !(flag === "--local-only" && !linkAgainst) &&
      !(
        flag === "--link-against" &&
        linkAgainst?.trim() &&
        !linkAgainst.startsWith("--")
      ))
  )
    throw new Error(
      "Usage: node scripts/backfill-takeaways.mjs <manifest.json> <new-run-directory> --approve [--local-only | --link-against <db>] (approve processing and embedding of new reviewed inputs; prior evidence requires separate approval)",
    );
  const { run, pendingCrossLinks } = await processReviewedBatch({
    manifestPath,
    runDirectory,
    approved: approval === "--approve",
    plan: processingPlan({ localOnly: flag === "--local-only" }),
    linkAgainst,
  });
  if (pendingCrossLinks) {
    console.log(
      `Review ${join(run, "cross-link-candidates.json")} before approving upload of its exact takeaway and cited evidence text to Luna.`,
    );
    console.log(
      `Then run: node scripts/judge-cross-links.mjs '${run.replaceAll("'", "'\\''")}' --approve`,
    );
  } else {
    console.log(
      `Backfill complete: ${run}. Review the artifacts before importing separately.`,
    );
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
