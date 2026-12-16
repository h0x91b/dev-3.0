Short: PRs in other repos link correctly

Agents now name a PR in another repository as GitHub's `owner/repo#N`, which dev3 already links to the right repository, instead of `<pr:N>`, which always points at the task's own repository and so opened an unrelated PR. The agent protocol, the coordinator brief and the ask-dev3 guide say so, and `dev3 pr watch --pr` given a URL or `owner/repo#N` now explains that a PR in another repository cannot be watched.

Contributed by @BnayaZil (h0x91b/dev-3.0#2555)
