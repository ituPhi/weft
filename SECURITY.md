# Reporting security or privacy issues

Use GitHub’s [private vulnerability report form](https://github.com/ituPhi/weft/security/advisories/new). If private reporting is unavailable, open a public issue **only** to request a private contact channel; do not include technical details, identifying project information, or attachments. Maintainers should enable private vulnerability reporting before public launch.

A useful private report names the Weft revision, operating system, Node version and affected stage (preparation, model processing, import, query or inspection). Describe what boundary you expected and what happened instead. Use a minimal **synthetic** session if possible. If a credential was exposed, revoke it rather than including it in the report.

Do not upload `.env`, Pi or OpenCode histories, prepared transcripts, `relationships.json` from real projects, database files, credentials, or `.local/` directories to public issues or CI artifacts. Even short excerpts, embeddings and file paths can identify projects or people.
