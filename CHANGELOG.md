# Changelog

User-facing changes, newest first. [How Weft versions and releases work](docs/releases.md).

## Unreleased

### Added

- [Search personal Pi sessions](docs/session-catalog.md) with `weft sessions` and preview matching exchanges across explicitly approved checkouts. Searchable text stays in a separate local cache; `weft sessions clear-cache` removes it without touching session files.
- Select an Ollama profile in the centralized Weft configuration for reviewed processing and semantic query embeddings. `weft config show` displays the effective configuration offline. The default hosted workflow is unchanged.

### Fixed

- Standalone hosted extraction, classification and relationship judgments honor the selected profile’s model names, just like reviewed batch processing.
- A missing Ollama model no longer consumes the default run directory. Failures after processing starts preserve the partial run and explain how to start a fresh one.

**Database compatibility:** New databases use schema v10. For v9, stop database users, back up the database, then run `weft init --upgrade-v9` from the owning repository. Plain `init` does not migrate existing memory.

## 0.2.0 — 2026-12-07

### Added

- The inspector dashboard shows project totals, how many insights have cited evidence, and up to three relationships between insights from different sources.
- Open multiple local memory databases with `weft inspect` and switch between them in the inspector.
- The Pi session picker shows declared parent and fork relationships so you can review related sessions together.

### Changed

- The inspector makes it easier to move between sources, insights, and evidence. Source summaries and cited messages render Markdown, and graph labels and relationship controls are easier to read.
- The reviewed import and query-only Pi guides make it clearer how to select sessions, import them, and verify claims against cited evidence.

### Fixed

- Explicit memory database paths now preserve the owning repository's identity when importing sessions or nominating cross-session links.
- Decisions API calls retry up to twice on HTTP 503 during classification and relationship review.

**Database compatibility:** Schema stays at v9. Existing v9 databases do not need a migration or reimport. For older databases, follow the v9 upgrade guidance below.

## 0.1.0 — 2026-12-02

### Changed

- Pi and OpenCode now enable semantic search when `OPENAI_API_KEY` is available. Searching indexed takeaways sends the search text to OpenAI. Set `WEFT_SEMANTIC_SEARCH=0` to opt out; local keyword and citation lookups still work.

### Added

- Import reviewed Pi sessions and OpenCode exports into local project memory. Takeaways retain citations to the messages that support them; approving model processing and importing the result are separate steps.
- Discover related takeaways within a batch by embedding similarity. Only relationships supported by the cited evidence become graph edges.

**Database compatibility:** New databases use schema v9; existing v9 databases need no migration. To upgrade v7 or v8 to v9, stop writers, back up the database, and run `weft init --upgrade-v7` or `weft init --upgrade-v8` for the matching version from the owning repo. For v6, [reimport a matching run against a backup copy](README.md#semantic-search-in-pi-and-opencode) with `--upgrade-v6`. Plain `init` does not migrate or reprocess existing memory. To preserve a legacy database unchanged, [import into a separate scratch database](docs/agent-import.md).
