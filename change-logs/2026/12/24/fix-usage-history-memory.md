Short: Usage stats no longer freeze dev3

Opening usage statistics no longer freezes the app or takes gigabytes of memory on machines with a long agent history. The scan runs in the background, saves only what changed, and stays fast after a restart. Agent logs over 2 GB, which used to be skipped, are now counted, so totals can rise once. If the first scan is still running, `dev3 stats usage` says so instead of reporting a socket timeout.
