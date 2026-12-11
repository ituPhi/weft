# Source releases

Weft is distributed as source under [Apache-2.0](../LICENSE). `package.json` stays private to prevent accidental npm publication. A software version (for example, `v0.1.0`) and a memory database schema version (currently `v10`) answer different questions: checking out a tag never upgrades an existing database.

**Guided release in Pi:** From the Weft checkout, enter `/skill:weft-release 0.1.0` (substitute your intended version). This project-local skill is excluded from automatic model selection. It starts with read-only checks, asks before release actions, and leaves the final **Publish release** click to you. Use `/reload` if you just added the skill to an active session. The manual workflow below works without Pi.

## Before the first public release

- Verify you have rights to redistribute the tracked code, examples, images and documentation under the stated terms. Check third-party licenses; the root license is not a relicense of third-party work.
- Review **all history and refs that will be published**, not just the current tree. Look for private transcripts, database and WAL files, model packets, embeddings, benchmark screenshots, real client or project identifiers, private paths and credentials. Review release notes and any files previously uploaded to GitHub separately. `.gitignore` does not remove historical content. Stop if permission is uncertain; removing a file in a new commit is not historical redaction.
- Enable private vulnerability reporting, secret scanning and push protection where available. Protect `main` and release tags; allow only maintainers to publish. Configure required CI checks in GitHub after their first successful run. These are repository settings, not things the workflow silently changes.
- Follow the [README setup](../README.md#get-started) from a clean checkout with no `.env` or private fixtures. Verify the repository database initializes successfully. Require hosted CI results before advertising platform support; the Linux-only isolated benchmark harness is not part of a user installation.

## Version numbers and changelog entries

During `0.x` development, use a patch bump for compatible fixes (for example, `0.1.0 → 0.1.1`) and a minor bump for new features or breaking changes (`0.1.1 → 0.2.0`). Label breaking changes explicitly; a version number alone does not tell someone whether an import command or stored database will still work.

Keep [CHANGELOG.md](../CHANGELOG.md) in newest-first order. Between releases, write under `Unreleased`. Use headings such as **Added**, **Changed**, **Fixed**, or **Breaking changes** only when needed. Every release needs a **Database compatibility** line: schema version, whether a migration or reimport is needed, and any action users must take. Keep examples synthetic. GitHub’s generated commit list is a cross-check, not a substitute for this summary.

## Cut a release deliberately

1. Prepare a release commit. Set `package.json` to the chosen version and move the pending changelog entries under `## X.Y.Z — YYYY-MM-DD` using the intended release date. Leave a fresh `## Unreleased` heading above it. Merge that commit and the workflow files into `main`; wait for CI on the exact commit you intend to tag.
2. On the reviewed default branch commit, create an annotated tag such as `v0.1.0` and push **only that tag** when ready to release. Never move an existing release tag. Pushing the tag triggers verification and creation of a **draft**, not a public release.
   Example for the first release (run only when authorized to release):

   ```sh
   git switch main
   git pull --ff-only origin main
   git status --short --branch                 # clean, not ahead of origin/main
   git show -s --oneline HEAD                  # confirm the reviewed commit
   node -p "require('./package.json').version" # must print 0.1.0 for this example
   git tag -a v0.1.0 -m "Weft 0.1.0"
   git push origin v0.1.0
   ```

3. Watch **GitHub → Actions → Draft release**. The [workflow](../.github/workflows/release.yml) checks the tag against the package version and reruns verification before creating a draft. Under **Releases**, edit that draft: copy the matching changelog section into the release notes. Include what changed, who should upgrade, installation from that tag (`git clone --branch v0.1.0 https://github.com/ituPhi/weft.git` for this example), platforms verified, and schema compatibility. If migration is needed, name the source and target schemas, backup steps, explicit upgrade command and verification. If none is needed, say so.
4. Check that the draft points to the intended tag and commit and contains no private artifacts. A maintainer publishes the draft manually. No npm publish, binaries, database uploads or model calls belong in a release workflow.

If verification fails, do not publish. Diagnose the failing revision, review a fix and use a new version/tag rather than rewriting published history.
