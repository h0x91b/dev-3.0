Short: Safer "Open in…" apps and config writes

dev3's host now stores only "Open in…" apps it can actually launch (a plain app name, no path or option, no clash with a built-in) and says so under the field when a name will not be saved, checks them again before opening, and reads or writes a project's `.dev3` config only in the project itself or one of its task worktrees, never through a symlink that leads out of it.
