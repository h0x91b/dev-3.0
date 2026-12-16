Short: CLI help matches task completion

The top-level `dev3 --help` no longer says "completed" and "cancelled" are UI-only statuses that destroy the worktree: agents request them with `dev3 task move`, and the user approves. It also lists `dev3 dev-server logs`, the `--wait`, `--all` and named-server options, and the `--duration` option of `dev3 notify`.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2608)
