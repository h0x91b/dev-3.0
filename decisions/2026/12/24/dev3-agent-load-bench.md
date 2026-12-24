# The dev3 Agent load bench drives the shipped send path in a sandboxed HOME

## Context

Speed work on dev3 Agent (the chat journal, the worker pool, the board cache) needs one number per change: how many chats one Mac carries, and what gives way first. Each change came with its own small bench, so their numbers did not compare, and none of them loaded the board and the chats together, which is where they get in each other's way.

## Decision

`bun run bench:agents` (`src/bun/harness/__tests__/load-bench/`) is run by hand on macOS. It is in no test tier and no CI job; only its arithmetic has a unit test.

- **It calls the shipped code, not a model of it.** The host process starts `harnessConversationHandlers.sendHarnessMessage` with the real runner, workers, ledger and `data.ts`; only the window is replaced by a counter. `--repo <checkout>` picks whose source runs, so a change to the pool or the store is measured without a line in the bench, and one version of the bench measures both sides of a comparison.
- **Three processes.** The fake model and the parent that samples memory and CPU live outside dev3: a frozen main thread is still measured, and the bench's own work never lands in dev3's figures. Per-thread CPU comes from `proc_pidinfo`, because the process total hides one saturated worker.
- **Tools stamp their own start and end.** Our time per step is the gap around them. A busy Mac makes tools slower; that is not our time.
- **Chats start at a constant pace** (10 a second) whatever their number, so "broke after N seconds with M live turns" means the same at 50 and at 1000.
- **`sandbox-exec` is the safety net.** No network but localhost, no write outside the run's folder, and no read of the Keychain, sign-ins or live dev3 data. A bug in the bench fails instead of touching a real account.
- **One command lasts two minutes at most**, builds, seeding and every size included. The bench can take the whole Mac: a series of runs at up to 1000 chats drove the load average to 389 and slowed everybody's work. At the limit it kills its own processes and prints what it measured; `--max-seconds` is the only way to get longer. A cut run still shows how turns start and what gives way, but its counts are of what it got to.
- **It starts dev3 with the HTTP limit the measured checkout ships** (`src/shared/http-request-limit.ts`), because the packaged app is started that way and Bun reads it only at launch. `--max-http` overrides it.
- **Run it with the packaged app's Bun when the runtime matters**: the bench uses the Bun it is started with, and the result names its version.
- **Memory is guarded by footprint, swap growth and the system's pressure level.** The "free" percentage hardly moves on a 128 GB Mac even with 25 GB in use.

The limits that make something "broken" (`BREAK_LIMITS` in `report.ts`) are judgements. They stand in one place so both sides of a comparison use the same ones.

## Risks

- The machine is shared, and its load changed from 17 to 215 within one series. Every result carries the load, the lateness of an idle timer and of the fake model; `--compare` warns when the load differs by more than half.
- Failed card moves are counted from dev3's log lines, because the move itself reports nothing; a unit test fails when those lines change. What the user is left with does not depend on them: after the run every stored card is compared with its last turn.
- A Mac that sleeps makes every time wrong. The bench compares wall and monotonic time and drops such a run.
- The renderer is absent: pushes are counted and serialized, not drawn.

## Alternatives considered

- **Extending the contract driver.** It keeps every raw request for its assertions, which is gigabytes at 1000 chats.
- **Driving the packaged app.** It needs a window and a real profile, and it hides which thread is busy.
- **A synthetic loop over the worker protocol.** Cheaper, but it skips the board and the ledger, and the board is what broke first.
