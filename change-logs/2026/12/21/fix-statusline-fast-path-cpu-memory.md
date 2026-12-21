Short: Much lighter Claude status line

The `dev3 statusline` call that Claude Code re-runs on every conversation update in every dev3-launched agent now costs about 0.01 s of CPU and 38 MB instead of about 0.2 s and 350 MB: it no longer loads the full CLI or parses the whole task store, and the compiled CLI keeps dynamically imported commands out of its startup, which also trims every other `dev3` command (about 0.06 s and 62 MB instead of 0.1 s and 87 MB). The status line itself is unchanged.
