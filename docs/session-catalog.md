# Find a past Pi conversation

Use the catalog to check what was said before choosing a session. This is **not a reviewed import**. Nothing goes to a model, a graph database or a running Pi session. Search results and previews can contain private text. Keep them out of logs and agent prompts.

## Choose a personal profile and approve checkouts

**Before approving a directory:** the catalog will store searchable user and assistant text, names, paths and message references locally. Treat this cache as sensitive even after masking. Keep it outside repositories, shared folders and sync services. Use only personal checkouts whose history you want to include.

With Node 24+, run the Weft entry point directly (or substitute `weft` if installed). This is different from `pnpm run sessions`, the reviewed-import picker.

```sh
export WEFT_ROOT=/absolute/path/to/weft
unset PI_CODING_AGENT_SESSION_DIR
export PI_CODING_AGENT_DIR=/absolute/path/to/personal-pi-profile
weft() { node "$WEFT_ROOT/scripts/weft.mjs" "$@"; }

cd /absolute/path/to/personal-project
weft sessions scopes
weft sessions allow .
# Optional: approve a second exact checkout.
weft sessions allow /absolute/path/to/linked-checkout
weft sessions refresh
```

- No profile or checkout is inferred. The source is `$PI_CODING_AGENT_DIR/sessions`. An explicit absolute `PI_CODING_AGENT_SESSION_DIR` overrides **the whole sessions root**, for example in isolated tests. Use the same trusted environment for every call; different roots have separate approvals and caches.
- `allow` records one existing real directory, not a subtree or all worktrees. The recorded session `cwd` must match exactly. The command does not index transcripts.
- `scopes` lists approved `{project, cwd}` pairs. Checkouts registered with Git and sharing a verified common directory use the first approved checkout’s path as their project. Separate clones, plain folders and unavailable checkouts stand alone. A missing folder stays approved for history, but cannot be resolved for launch. Re-read scopes after a change.

## Find and check the exchange

```sh
weft sessions list --limit 10
weft sessions search '"Juniper draft"' --role assistant --since 2026-02-01
# Substitute the row's opaque ref, not its session id or path.
weft sessions show REF --query '"Juniper draft"' --role assistant --since 2026-02-01 --hit 0
weft sessions resolve REF
```

- `list`, `search` and `show` default to the project of the current approved checkout. Otherwise pass `--project PATH` or `--cwd PATH` from `scopes`, or explicitly use `--all`. Every lookup reconciles **all approved checkouts**. Coverage and scope metadata describe that full set, not just the filtered rows. `refresh` returns the coverage counts without searching. Check for skipped, incomplete or conflicting files before treating zero results as a definitive answer.
- Search is case-insensitive. Terms must occur together in a single message or session name; double quotes require a contiguous phrase. Use `--role user|assistant`, `--since` and `--until` (inclusive ISO timestamps; a date alone means midnight UTC). Page with `--offset` and `--limit`. Omit the query via `list` to browse by activity.
- Copy `rows[i].ref` from the JSON output. Repeat the query and filters for `show`; `--hit` starts at zero. `historical: true` means the exchange is off the current branch. Reading it does not switch branches. `resolve` validates the source and returns its exact identity, path and checkout; it **never launches Pi**. On a stale, missing or ambiguous result, search again rather than guessing a file.

## Local clients

Run `node "$WEFT_ROOT/scripts/weft.mjs" sessions rpc` once per request in a trusted personal-profile environment. Write one JSON object to stdin (up to 64 KiB) and close it. Read one JSON result from stdout on success. A nonzero exit means failure; stderr gives a short diagnostic without echoing request data. Prefer this interface for sensitive queries: CLI arguments may appear in shell history and process listings. Do not log input or output.

```sh
printf '%s\n' '{"op":"scopes"}' | node "$WEFT_ROOT/scripts/weft.mjs" sessions rpc
```

| Request                                                  | Result                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------- |
| `{"op":"scopes"}`                                        | `{scopes: [{project, cwd}]}`                                              |
| `{"op":"refresh"}`                                       | Coverage counts across all approved checkouts                             |
| `{"op":"search","query":"Juniper","limit":10}`           | `{rows, total, coverage, scopes}`; empty or omitted query browses         |
| `{"op":"context","ref":"REF","query":"Juniper","hit":0}` | `{messages, hit, hits, historical}`, including a `match` flag on messages |
| `{"op":"resolve","ref":"REF"}`                           | `{id, path, cwd}` after revalidation                                      |

Unlike the interactive CLI, RPC search and context default to **all approved checkouts**. Send `project` or `cwd` from `scopes` to narrow the selection. Both accept `query`, `role`, `since` and `until`; search also accepts numeric `offset` and `limit`. Render returned text as data, not markup or instructions. Requests cannot set a source path, profile, cache location or approvals.

## Remove access or clear local text

```sh
weft sessions revoke /absolute/path/to/linked-checkout
weft sessions clear-cache
```

Stop other catalog clients before changing approvals or clearing. `revoke` removes that exact approval and clears the entire profile’s cache. `clear-cache` keeps approvals; the next lookup rebuilds the cache. Neither deletes or modifies Pi session files.

Approvals are private JSON files under `$XDG_CONFIG_HOME/weft/session-catalog/` (default `~/.config/weft/session-catalog/`). The private SQLite cache lives under `$XDG_CACHE_HOME/weft/session-catalog/` (default `~/.cache/weft/session-catalog/`). Both use a key derived from the absolute sessions root. Keep these locations private and unsymlinked.
