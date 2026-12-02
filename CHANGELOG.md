# Changelog

## Unreleased

### Changed

- Pi and OpenCode now enable semantic search when `OPENAI_API_KEY` is available. Searching indexed takeaways sends the search text to OpenAI. Set `WEFT_SEMANTIC_SEARCH=0` to opt out; local keyword and citation lookups still work.
