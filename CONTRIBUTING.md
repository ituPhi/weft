# Contributing to Weft

Exploratory PRs are welcome. You don’t need to open an issue first: keep the first experiment small and tell reviewers what you want to learn. Flag changes to what Weft stores, sends to an external model, or treats as evidence early in the PR.

- **Start with a concrete memory problem.** What should a future collaborator be able to recover, and what would count as a useful answer?
- **Keep the path to the source intact.** A takeaway is a pointer, not proof. Make it easy to inspect the original messages and distinguish what someone planned, reported, or verified.
- **Use synthetic examples in tests and PRs.** Keep real transcripts, databases, and run outputs private. Put scratch data in Git-ignored `.local/`. Selecting a session is not permission to upload it: review the prepared text and obtain approval before sending it to an external model.

## What every PR should say

Write in plain language so someone new to Weft can understand the change:

1. **Goal:** What problem are you solving, and why does it matter? What would success look like?
2. **Change:** What does the PR do, and how does it solve the problem?
3. **Why this approach:** Why is it a good fit? Name the main trade-off or a simpler alternative if it helps explain the choice.
4. **How to verify:** Give the setup, commands or steps, and expected result so a reviewer can try it end to end. Run `pnpm run check` and the relevant tests; for Python benchmark harness changes also run `pnpm run check:python` ([setup](benchmarks/isolated/README.md)). In your review, state what you actually verified and what you didn’t.

Retrieval benchmarks are on demand, not a PR gate. When one is requested, use the [benchmark protocol](docs/retrieval-benchmark-protocol.md) and the requested baseline (no Weft or a previous Weft version). Report what you measured and its limits. Otherwise describe the checks appropriate to the change.

If your PR changes what users can do, what gets sent or stored, or what they must do to upgrade, add a short entry under `Unreleased` in the [changelog](CHANGELOG.md). Describe the effect, not the commit; internal refactors with no user-facing impact do not need an entry.

For security-sensitive reports, use the [private reporting instructions](SECURITY.md), not a public issue. Maintainers preparing a version should follow the [source-release checklist](docs/releases.md).

See the [README](README.md#get-started) for setup and [AGENTS.md](AGENTS.md) for command shortcuts.
