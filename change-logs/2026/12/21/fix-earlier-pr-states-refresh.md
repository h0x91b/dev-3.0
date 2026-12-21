Short: Earlier PRs show their real state

Earlier pull requests on a task now pick up their real GitHub state (merged or closed) instead of staying "open" forever: Refresh PR status re-reads them at once, and the background poll checks the still-open ones every 15 minutes in one small request, so the card's PR popover and `dev3 task show` stop listing merged PRs as open.

Suggested by @banuni (h0x91b/dev-3.0#2601)
