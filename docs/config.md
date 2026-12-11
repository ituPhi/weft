# Model configuration

Weft uses one user-level config file across repositories: `$XDG_CONFIG_HOME/weft/config.json` if `XDG_CONFIG_HOME` is an absolute path, otherwise `~/.config/weft/config.json`. From the Weft checkout, run `pnpm run weft config show` to see the resolved path, active profile, endpoint, and models. This is an offline check: it does not read credentials, download models, or contact a provider.

If the file is absent, Weft uses the built-in hosted profile shown below. If the file exists but is invalid, model operations stop rather than falling back to OpenAI. Keep `OPENAI_API_KEY` in the environment, not in this file.

## Choose a profile

This example selects Ollama. To switch to OpenAI, change `activeProfile` to `hosted`. For local-only setup, the [Ollama example](../examples/ollama.config.json) is ready to copy.

```json
{
  "activeProfile": "local",
  "profiles": {
    "local": {
      "provider": "ollama",
      "endpoint": "http://127.0.0.1:11434",
      "inference": { "model": "qwen3:8b", "contextTokens": 8192 },
      "embeddings": { "model": "embeddinggemma" }
    },
    "hosted": {
      "provider": "openai",
      "inference": {
        "extractModel": "gpt-6.1-sol",
        "decisionModel": "gpt-6-luna"
      },
      "embeddings": { "model": "text-embedding-3-small" }
    }
  }
}
```

- **Ollama:** `inference.model` handles extraction, classification, and relationship judgments. `contextTokens` sets its context budget. The endpoint must be a loopback HTTP(S) origin; use installed local models and disable cloud features on the trusted daemon. Follow the [Ollama setup guide](agent-setup.md#optional-configure-ollama-for-weft) for installation details.
- **OpenAI:** `extractModel` handles extraction and optional standalone consolidation; `decisionModel` handles classification and relationship judgments. Standalone hosted commands use these same settings. The endpoint is fixed at `https://api.openai.com` and the supported hosted embedding model is `text-embedding-3-small`.
- **Embeddings:** `embeddings.model` is used for both takeaway indexing and semantic queries. Changing profiles does not convert existing vectors. Use a scratch database when trying a different embedding space. Set `WEFT_SEMANTIC_SEARCH=0` to disable query embeddings without disabling local citation lookups.

## Process a reviewed batch locally

After reviewing the input and confirming the profile, run `pnpm run weft process "$batch" --approve --local-only`. The flag requires an Ollama profile even if the config changed since you inspected it. Weft checks both installed models before creating `run-01`; a missing model leaves the same directory name available for retry. If a later stage fails, the partial run is kept and Weft prints instructions for a fresh run. [Database import](agent-import.md#generate-inspect-then-import) is a separate decision.

These settings control Weft’s model calls, not your coding agent’s model. If retrieved excerpts must stay out of a hosted agent conversation, inspect them in the local browser instead.
