# Remove idle time shared by all renderer tests

## Context

The fast renderer tier (11,605 tests) spent much of its time asleep or on work no test looks at.

## Investigation

- `user-event` sleeps in a `setTimeout(0)` after every key press and pointer move. On 120 component files, alternating runs: test time 43 to 44 s with it, 33 to 38 s without.
- `vi.useFakeTimers({ shouldAdvanceTime: true })` moves fake time in 20 ms steps, so each of those sleeps waited up to 20 ms. `TaskHeader.test.tsx`: 10 s to 6 s with 1 ms steps.
- React's development build captures an Error stack per element: 10.5% of the instructions on six heavy files (five alternating pairs).
- Dozens of tests slept for real on hover delays, debounces and toast batches.

Judge CPU by `instructions retired` from `/usr/bin/time -l`. It repeats within about 1%, while seconds for one configuration varied by 30% on a shared Mac.

## Decision

- `test-user-event.ts`, aliased in `vitest.config.ts`, defaults `delay` to `null` and gives React five turns of the event loop after each call to run passive effects.
- `test-render-speed.ts` sets 1 ms clock steps and reports React's owner-stack budget as spent.
- happy-dom may not navigate: a click on a link loaded the real github.com page in every run, and parsed it.
- Tests that slept take `startAutoClock()`. That clock stands still while a wait helper lets queued work settle; otherwise a toast could appear and expire inside one `findBy`.

## Risks

A fake clock can hollow out a "nothing happened yet" check. When moving such a test, set the delay in the source to 0 and compare which tests fail before and after. Of 85 delays in the touched modules 84 were checked (`DEFAULT_CHECK_INTERVAL_MS` at 0 hangs the old tests too); four tests had lost a catch and got it back. Set a polling interval to 1, not 0: the fake clock repeats a zero interval forever, and the worker runs out of memory. The clock does not move `performance.now()`, so code that paces itself by it keeps the real clock. React warnings in tests lose their owner frames.

## Alternatives considered

- Re-checking Testing Library's `waitFor` before its first pause: no measurable gain.
- Remembering module answers per worker, by patching vitest: about 3%.
- Reusing V8 bytecode between files in a worker: about 7% of instructions, for a hook into `node:vm`. Not taken yet.
