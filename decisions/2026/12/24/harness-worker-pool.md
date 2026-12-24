# dev3 Agent chats run in a pool of up to 32 workers

## Context
All chats of one account and extension set shared one worker thread, so a hang or a crash in one of them ended all the others. The target is 100-250 chats at work at once, and 1000 without a lost turn.

## Investigation
A worker costs about 105 MB, another ordinary chat in it 3-5 MB, so a thread or a process for every one of 1000 chats would need about 110 GB. The figures here come from Bun 1.3.14 unless they say otherwise; dev3 ships 1.4.5 (`decisions/2026/12/21/package-bun-1-4-5.md`). A load bench at 0ce92beabc (fake model, 100 and 250 chats) compared maxima. With 32 workers our own time per step at 250 chats fell from 3.5 s to about 0.1 s. With 64 it fell no further, and dev3's main thread stood still for about 20 s while they started. Stack samples showed the main thread and the workers waiting for `JITWorklist`, a lock JavaScriptCore has once per process: every collection and every function that gets hot takes it, and a worker that loads pi does both all the time. So the number of workers cold at once matters, not CPU.

Starting workers alone, with one short turn each, one run per row:

| Workers | Loading at once | All turns done | CPU | Longest main-loop delay |
|---:|---:|---:|---:|---:|
| 32 | 32 | 3.7 s | 24 s | 31 ms |
| 32 | 8 | 3.2 s | 23 s | 36 ms |
| 32 | 4 | 2.4 s | 17 s | 7 ms |
| 32 | 2 | 4.6 s | 17 s | 11 ms |
| 64 | 64 | 17.6 s | 85 s | 223 ms |
| 64 | 4 | 7.7 s | 42 s | 18 ms |

Four at once is both the fastest and the calmest. The 20 s stop itself did not show here: this main thread had almost no work and heap of its own. An idle worker that ran a turn keeps about 95 MB.

Repeated on Bun 1.4.5 with the files of a packaged macOS app, on a machine under heavy load: an idle worker keeps about 70 MB. Starting 32 took 12-15 s with 4 at a time and 9-10 s with 32 at once, but the main thread stopped for at most 0.15-0.18 s instead of 0.29-0.44 s. Dev3 has to stay responsive while they start, so the limit stays.

**Stopped workers leave nothing on 1.4.5.** On 1.3.14 each one kept about 5 MB for good when its entry file began with `// @bun`, which `bun build --target bun` always writes. Six rounds of 16 workers with a real turn each stay at 57 MB on 1.4.5, and 100 chats at once end at 227 MB after the idle workers stopped. A thin entry without the marker avoided the leak on 1.3.14 too; it was dropped, since no dev3 build ships that version.

Sharing one state between workers mattered in one place only: `decisions/2026/12/24/token-renewals-noted-beside-auth-json.md`.

## Decision
`src/bun/harness/worker-pool.ts`, behind the unchanged `harnessAccountWorker(account)`. `HarnessAccount.chat` names the conversation a turn is for.

- **Size.** `MAX_HARNESS_WORKERS` = 32 for all of dev3. Workers start only when chats need one, end after 5 idle minutes, and the last one stays (`MIN_HARNESS_WORKERS`). One with a running turn, a subagent included, is never retired for size.
- **Starts.** At most `MAX_STARTING_WORKERS` load pi at once. A new worker loads it right away (`load`), not with its first turn. A chat beyond that shares the least busy worker instead of waiting. While any worker loads, a warm one takes up to `CHATS_ON_WARM_WORKER` chats before one more goes to a cold one: in six pairs of runs with ten new chats a second, the p95 time to the first request fell in every pair, from 3.0-5.0 s to 2.0-3.2 s. Each time a worker is warm the pool starts the next while an account has more running chats than workers, so their next turns find one ready.
- **Placement.** A chat whose turn or subagent is running joins that worker: they share one fate and one confirm queue. Otherwise an idle worker, the chat's last one first; otherwise a new one; at the maximum the least busy, again the chat's last one when it is no busier.
- **Holds.** A picked worker counts the turn before it starts, since its model is settled in between; without that a burst lands on one worker. A hold ends when the turn starts, or after a minute.
- **Several accounts.** A worker carries one account's env and one extension set, so it cannot serve another. At the maximum an account packed tighter takes a worker from one packed looser: an idle one at once, a busy one when its turns end, one at a time.
- **In the log.** Each start writes `Started a dev3 Agent worker` with the workers that live now and the maximum. There is no user setting for the maximum: going back to one worker per account means reverting, or `maxWorkers: 1` in `configureHarnessRuntime`.

## Risks
- **The maximum is soft in one case.** An account with no worker gets one although 32 are busy, and may start one although enough are starting: refusing or ending a turn would be worse. The pool shrinks back as turns end.
- Up to 32 workers are about 2.2 GB when idle, more while they work. Each one lists its account's models itself, once an hour.
- Chats that share a worker still share its hang. After a burst with no warm worker, such as a restart that resumes 100 chats, they sit on the first few until their turns end: a running turn cannot move.
- A chat that moves to another worker loses the provider's open WebSocket.

## Alternatives considered
- **A worker or a process per chat:** full isolation, about 105 MB each without a bound.
- **A maximum of 64:** the freeze above, and no gain in time per step.
- **Making a turn wait up to 3 s for a less crowded worker:** built and measured in five pairs of bursts. The fullest worker had 7-8 chats instead of 25 (100 chats at once), but the p95 time to the first request rose in every pair, by 0.6 to 3.8 s.
- **A maximum per account:** simpler, but memory then grows with the number of accounts.
- **Keeping sessions open between turns:** not chosen. Placement already prefers the chat's last worker, which is where an open session would be.
