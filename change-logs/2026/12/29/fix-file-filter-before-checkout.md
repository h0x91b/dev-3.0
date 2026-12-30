Short: Left-out folders never reach disk

The Worktree File Filter now applies before git writes any file, so a folder you leave out never reaches the disk and a worktree of a huge repository is ready in seconds. Before, git wrote every file first and then deleted the ones left out. The agent is now told which folders its worktree lacks and how to get one back, and `.dev3` is always kept.
