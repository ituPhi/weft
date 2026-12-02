# Optional OpenCode runtime smoke test

From the checkout, with Node 24+, Git, the Weft dependencies installed, and
OpenCode 1.18.27 installed:

```sh
node tests/opencode-query-smoke/run.mjs
# Or select a binary explicitly:
node tests/opencode-query-smoke/run.mjs /absolute/path/to/opencode
```

The script prefers `~/.opencode/bin/opencode`, then looks on `PATH`. It runs
outside the normal `tests/*.test.mjs` suite. It gives OpenCode an isolated
HOME, XDG directories, and Git repository with a seeded LadybugDB file. A fake
localhost model asks OpenCode to run `weft_query`; the script checks that the
model receives the exact row from the database. It uses no model credentials
and routes the package registry to localhost as well. OpenCode's background
global SDK installation may log a 404 there; the plugin uses the SDK already
installed in the checkout. Temporary files are removed after the run.
