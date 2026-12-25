# `bun run test` takes the cores that stand idle

## Context
On 2026-12-25 `bun run test` took 57 s on a quiet 16-core Mac, and the goal was 30 s. The run is as long as its slowest suite. The renderer needs about 300 CPU seconds, the backend 160, the CLI 25, and the fixed total of 9 workers gave the renderer and the backend 4 each, whatever else the machine did.

## Investigation
Renderer worker time on 4 workers: tests 47%, imports 27%, setup 16%, happy-dom 3%. A CPU profile is flat: happy-dom 16%, react-dom 14%, garbage collection 10%, no single thing to remove. The largest item left was the worker total. Paired runs, alternating, on a Mac other agents kept at load 25 to 60:

| Split (renderer/backend/CLI) | Wall, two rounds |
|---|---|
| 4/4/1 | 117 s, 117 s |
| 7/6/2 | 79 s, 104 s |
| 8/8/3 | 89 s, 80 s |

Every round lost 7 to 15 backend tests to 5 s timeouts, the smallest split included, so the extra workers did not cause them. No quiet machine was available: the time on one is not measured.

## Decision
`scripts/test-budget.ts` measures idle cores for half a second and prints the total, which `bun run test` and `bun run test:full` export as `DEV3_TEST_CONCURRENT`. `concurrentBudget` in `test-workers.ts` returns the old 9 of 16 on a busy machine and, on an idle one, every idle core but two, which stay free for the installed app. More than the base needs 2 GB of RAM per worker. It reads the CPU clocks, not the load average, which showed 80 with 6 of 16 cores idle.

The 9 was the maintainer's choice for a quiet machine. On 2026-12-24 he put speed first: "my goal is the maximum development speed; the computer's resources can and should be used for the sake of speed".

## Risks
The reading is taken once: work that starts later shares the machine with a wide run. The fans are louder on an idle machine, which is what the fixed 9 avoided.

## Alternatives considered
A fixed higher total was rejected: it takes a busy machine from the other agents. Sharing modules between test files saves CPU (`isolate: false` halves some files) but 59 of 286 renderer files fail.
