# Harness contract scenarios run in memory unless their claim needs Bun

## Context

`harness-contract.test.ts` starts one Bun process per scenario, each with real workers and a local HTTP server. The
CPU this takes, not the number of scenarios at once, sets the time: on CI's four cores, 4 to 12 at once all took
139-173 s. The eight costliest scenarios took about 132 s of CPU together.

## Decision

The scenario stays as it is in `fixtures/contract-driver.ts`, and `fixtures/in-memory.ts` runs it inside vitest:

- **Real:** pi, dev3's turn, the worker's code, the conversations, the ledger and session files on disk.
- **Replaced:** the thread (`MemoryWorker`, messages cloned both ways), the provider's socket (`Bun.serve` and
  `WebSocket` as objects), and Bun's own functions the fixtures use.
- Each worker imports its own copy of the worker module, and `AsyncLocalStorage` gives it its own environment, `fetch`,
  `Date` and intervals, as a thread would have.

These files are their own vitest project on the `forks` pool, because pi's modules do not link inside a vm context.

A scenario moves only after its in-memory version turned red with the behaviour it protects broken in the product.
The claims below stay in the real group: the shipped chunk, Bun's own sockets and refusals, a process that dies, a worker
that hangs, and sessions a worker lets go of. `provider-auth` and `async-subagents` keep a small real part for that.

## Risks

- They run on Node. A difference between Node and Bun passes there unseen.
- pi's modules are shared by all workers of a file, so pi's module state (the Codex sockets) is reset as a worker ends.
- They still take seconds, so they are CI-only for now (`test-tiers.ts`).

## Alternatives considered

- **Mock pi.** Fastest, but the suite exists to catch a pi upgrade that breaks dev3.
- **Several scenarios in one Bun process.** Saves the start only, and one scenario's leftovers reach the next.
- **Fewer scenarios at once.** Does not reduce the work.
