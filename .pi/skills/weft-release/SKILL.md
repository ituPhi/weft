---

name: weft-release
description: Guide a maintainer through a Weft source release, from changelog PR to verified tag and GitHub draft. Explicit invocation only.
disable-model-invocation: true
---

# Guide a Weft release

Only start this workflow when the maintainer explicitly invokes `/skill:weft-release [version]`. Reading this file, discussing releases, or seeing the command in documentation is not authorization. Invocation starts a guided review, not permission to push or publish. Treat an optional version as data, never a shell command.

1. **Inspect first.** From the Weft repo root, read `docs/releases.md`, `CHANGELOG.md`, `package.json` and `.github/workflows/release.yml`. They are authoritative. Check the working tree, branch, remote, latest tags/releases and CI. Ask for the intended version if not supplied. If the tag or draft already exists, report its state; do not create another or move a tag. Stop on unrelated local changes rather than stashing or committing them.
2. **Prepare the notes.** Confirm the release scope, date and schema compatibility. For a first public release, ask the maintainer to confirm disclosure review is complete. If the DB dependency or schema changed, verify a disposable copy of a previous database; never upload private fixtures. Show the proposed version and changelog changes and ask before editing. Keep `## Unreleased` above the dated release section and npm publishing disabled.
3. **Review and merge.** Prepare the release change on a branch, stage only release files, and run the documented checks without bypassing hooks. Ask before committing, pushing the branch or opening its PR. Hand the PR to the maintainer for review and merge. On a later invocation, detect the merged notes and continue; don't repeat completed steps.
4. **Tag only on confirmation.** Fetch and verify the exact reviewed commit on `origin/main`, the package version, dated changelog section, successful CI for that SHA, and absence of the proposed tag locally and remotely. Show the **remote, full commit SHA and tag** and wait for explicit confirmation to create and push that annotated tag. Push only that tag, never `--tags`; never force-push or replace a tag.
5. **Hand off the draft.** Check the tag-triggered **Draft release** run. If pending, give the run URL; if failed, stop and report why. When it passes, point the maintainer to the draft and matching changelog section. Ask them to verify the tag, notes, schema guidance and absence of private artifacts, then click **Publish release** themselves. Never publish the draft or run `npm publish` from this skill.
