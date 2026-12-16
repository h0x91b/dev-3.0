The full test run (`bun run test`) now caps each renderer and backend test worker at 512 MiB before recycling it, so on a 12-core, 16 GB Linux machine the suite peaks around 5 GB instead of filling RAM and getting killed by the OOM daemon. `DEV3_TEST_VM_MEMORY_LIMIT` overrides the ceiling and a malformed value now stops the run with an error, while solo suites and CI keep vitest's default.

Contributed by @root1945 (h0x91b/dev-3.0#2513)
