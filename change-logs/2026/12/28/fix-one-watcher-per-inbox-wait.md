An outside agent that waits for replies with `dev3 sender inbox --wait` now keeps one folder watcher open for the whole wait, instead of closing it and opening a new one every second.

Contributed by @lschiaffino (h0x91b/dev-3.0#3250)
