Short: Groundwork for dev3's own harness

Groundwork for dev3's own agent harness behind the default-off `experimentalOwnHarness` beta: harness tasks live in a parallel `harness-tasks.json` and their own `harness-worktrees/` root, so older builds never see them, and while the beta is off they are hidden from the board, search, notifications and the CLI, which refuses commands naming one with exit code 54.
