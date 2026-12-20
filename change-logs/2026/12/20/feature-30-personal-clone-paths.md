Short: Personal clone paths for every task

A new `extraClonePaths` config key (Project Settings: "Personal Clone Paths") copies your own git-ignored files, such as `CLAUDE.local.md` or personal skill links, into every new task on top of the shared `clonePaths`, even when the repository commits its own list or turns cloning off; it is saved to `.dev3/config.local.json`, joined across config files, and ignored from a reviewed PR branch's worktree. Project Settings now also warns when the clone list it shows is hidden in tasks by a committed one, and `dev3 config set` points to the new key when that happens.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2731)
