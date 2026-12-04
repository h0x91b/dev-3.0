Short: Fewer disk writes from PR polling

PR status polling no longer rewrites the whole project task file every minute when a pull request's state has not changed; an unchanged state is re-saved at most every 15 minutes, so the `cachedAt` time in `dev3 task show --json` can now lag the latest poll by up to that much. A hibernated task in Your Review with an open PR now logs the deferred promotion to PR Review once instead of claiming a promotion on every poll.

Suggested by @noapo-island (h0x91b/dev-3.0#2475)
