Short: Per-account environment variables

Every managed agent account (Claude, Codex, omp, pi) can carry extra environment variables that dev3 adds to each launch on that account, for example to let a wrapper binary pick a profile. Keys set by other accounts are unset on launch so they do not leak through a long-lived terminal session.
