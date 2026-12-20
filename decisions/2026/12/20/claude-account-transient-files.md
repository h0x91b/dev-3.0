# Claude account dirs never link Claude Code's transient files, and heal dangling ones

## Context

`scaffoldClaudeAccountDir` (`src/bun/agent-accounts.ts`) links every entry of `~/.claude` into each
managed account dir and re-runs on every Claude launch (`getActiveClaudeConfigDir`,
`getActiveClaudeSessionEnv`) and on account add/login. Whatever `~/.claude` held at that moment was
linked, including lock files a plain `claude` session held for a second: `.storage-write.lock`,
`.oauth_refresh.lock`, `.oauth_refresh.lock.owner`, `history.jsonl.lock`.

## Investigation

Once the lock was released in `~/.claude`, the account-dir link dangled. An existing entry is never
re-scaffolded (`lstat` finds the link), so it stayed forever. Claude Code then found something at
the lock path it could neither create nor clear: settings saves were reported blocked and the OAuth
refresh could not run, so every session on that account stopped at "couldn't verify your sign-in"
until the links were deleted by hand. Dangling `history.jsonl.lock` links were also found on another
machine. Sharing these files was never needed: `history.jsonl` itself is linked, and its lock is
taken next to the real path.

## Decision

`isTransientClaudeEntry` (`*.lock`, `*.lock.owner`, `*.lck`, `*.pid`, `*.tmp[.<suffix>]`) is
excluded from sharing alongside private entries. `removeDanglingTransientLinks` deletes a symlink
in an account dir only when its name matches those patterns AND its target no longer resolves
(`stat` fails with ENOENT/ENOTDIR/ELOOP). It runs inside every scaffold (so before each launch) and
once at startup over every dir under `agent-accounts/claude/` (`healClaudeAccountDirs`, GUI and
headless). Linked slots (the user's own folder) are skipped; live links, regular files and dirs,
and `~/.claude` itself are never touched.

## Risks

Safe for the N-2 builds sharing `~/.dev3.0`: nothing is renamed or moved, and only a dangling link
is removed, which no build can read through. An older build still running may link a lock again at
its next launch; the newer build heals it on its own next launch or startup. A future shared entry
whose name ends in `.lock`/`.pid`/`.tmp` would stay unshared. A live lock link made by an older
build is kept until it dangles, then healed.

## Alternatives considered

An allow-list of shared entries: rejected for the reason in
`decisions/2026/07/29/claude-config-dir-share-by-default.md`. Adding the patterns to
`isPrivateClaudeEntry`: its stale-link cleanup removes live links too, and a live lock may be held
right now. Deleting every broken link in the account dir: a broken non-lock link (e.g. a removed
`commands` dir) is harmless and may come back, so the heal stays narrow.
