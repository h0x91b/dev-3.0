Short: Faster worktrees in big repositories

Creating a task's worktree in a big repository takes about half the time: git now writes the files with 4 workers (479,000 files: 40 s instead of 86 s at the median). Small repositories are as fast as before. Your git config is not changed, and a `checkout.workers` value you set yourself is kept.
