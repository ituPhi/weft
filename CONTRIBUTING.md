# Contributing to Weft

Exploratory PRs are welcome. You don’t need to open an issue first: keep the first experiment small and tell reviewers what you want to learn. Flag changes to what Weft stores, sends to an external model, or treats as evidence early in the PR.

- **Start with a concrete memory problem.** What should Pi be able to recover, and what would count as a useful answer?
- **Keep the path to the source intact.** A takeaway is a pointer, not proof. Make it easy to inspect the original messages and distinguish what someone planned, reported, or verified.
- **Use synthetic examples in tests and PRs.** Keep real transcripts, databases, and run outputs private. Put scratch data in Git-ignored `.local/`. Selecting a session is not permission to upload it: review the prepared text and obtain approval before sending it to an external model.

## What every PR should say

Write in plain language so someone new to Weft can understand the change:

1. **Goal:** What problem are you solving, and why does it matter? What would success look like?
2. **Change:** What does the PR do, and how does it solve the problem?
3. **Why this approach:** Why is it a good fit? Name the main trade-off or a simpler alternative if it helps explain the choice.
4. **How to verify:** Give the setup, commands or steps, and expected result so a reviewer can try it end to end. Run `pnpm run check` and the relevant tests; state what you actually verified and what you didn’t.

For changes to behavior, run an end-to-end benchmark on a representative task. State what you’re measuring, compare against the current behavior with the same inputs, and report the observed results and limits. A synthetic input is fine; the benchmark should run the actual workflow, not a mock. For retrieval changes, follow the [retrieval benchmark protocol](docs/retrieval-benchmark-protocol.md). If the PR doesn’t change behavior (for example, a typo fix), say so and describe the check you ran instead.

See the [README](README.md#get-started) for setup and [AGENTS.md](AGENTS.md) for command shortcuts.
