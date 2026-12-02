# Changelog

User-facing changes, newest first. [How Weft versions and releases work](docs/releases.md).

## Unreleased

## 0.1.0 — 2026-12-02

### Changed

- Pi and OpenCode now enable semantic search when `OPENAI_API_KEY` is available. Searching indexed takeaways sends the search text to OpenAI. Set `WEFT_SEMANTIC_SEARCH=0` to opt out; local keyword and citation lookups still work.

### Added

- Import reviewed Pi sessions and OpenCode exports into local project memory. Takeaways retain citations to the messages that support them; approving model processing and importing the result are separate steps.
- Discover related takeaways within a batch by embedding similarity. Only relationships supported by the cited evidence become graph edges.

**Database compatibility:** New databases use schema v9; existing v9 databases need no migration. To upgrade v7 or v8 to v9, stop writers, back up the database, and run `weft init --upgrade-v7` or `weft init --upgrade-v8` for the matching version from the owning repo. For v6, [reimport a matching run against a backup copy](README.md#semantic-search-in-pi-and-opencode) with `--upgrade-v6`. Plain `init` does not migrate or reprocess existing memory. To preserve a legacy database unchanged, [import into a separate scratch database](docs/agent-import.md).
