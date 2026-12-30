Short: Leave out one huge folder

The Worktree File Filter has a new mode, "Everything except": name the folders that new task worktrees go without, and they get the rest. Before, you had to list every folder you did want, and hidden or later added folders were missing until you listed them too. The setting is `sparseCheckoutExclude` in `.dev3/config.json`, so agents can set it for the whole team.
