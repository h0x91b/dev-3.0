Short: Fewer disk writes from PR polling

PR status polling no longer rewrites the whole project task file when a pull request's state has not changed, which was most task-file writes on large boards. A hibernated task in Your Review with an open PR now logs the deferred promotion to PR Review once instead of claiming a promotion on every poll.

Suggested by @noapo-island (h0x91b/dev-3.0#2475)
