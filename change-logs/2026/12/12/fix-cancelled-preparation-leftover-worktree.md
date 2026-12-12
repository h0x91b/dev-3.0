Short: Cancel during preparation leaves no folder

Cancelling a task while its worktree was being created no longer leaves a half-made folder that blocks every later start with a false "uncommitted or untracked files" error: Cancel now stops git's whole checkout, the processes it spawned included, and a start recognises a checkout git never finished (and git's leftover `initializing` lock) as dev3's own and reclaims it, while still keeping any file the checkout could not have written.
