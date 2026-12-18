Short: Per-account environment variables

Every managed agent account (Claude, Codex, omp, pi) can carry extra environment variables that dev3 adds to each launch on that account, for example to let a wrapper binary pick a profile. Keys saved on other accounts are cleared, or restored to the shell value, on launch so they do not leak through a long-lived terminal session; the project env is kept.

Contributed by @diverru (h0x91b/dev-3.0#2508)
