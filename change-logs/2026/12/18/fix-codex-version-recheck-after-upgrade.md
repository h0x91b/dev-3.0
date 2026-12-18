Short: Codex upgrades no longer trigger a stale "too old" warning

Upgrading Codex while dev3 is running no longer leaves new tasks warning that the old version is too old for the model and pausing 20 seconds before launch: the cached `codex --version` answer is dropped as soon as the binary on disk changes (a Homebrew upgrade re-points the same path, npm rewrites the file), and a cached "too old" is re-read once before the launch is paused.
