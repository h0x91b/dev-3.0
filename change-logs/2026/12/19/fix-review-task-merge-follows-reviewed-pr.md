Short: Review tasks merge with their PR

A review task made with `dev3 task create --pr N` no longer gets a "Branch merged — is the task complete too?" offer just because its own empty review branch looks merged; the offer now comes only once the reviewed PR has merged, names that PR and its title, and an offer an earlier version raised too soon is withdrawn without silencing the real one. A review task that carries commits of its own is still judged by its branch.
