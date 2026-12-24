# Poll `vi.waitFor` every 10 ms in the backend and renderer suites

## Context

`vi.waitFor` re-checks its callback every 50 ms by default, so a condition that becomes true one tick after the first check still costs a full 50 ms. The backend suite makes 455 such calls; in `harness-conversation.test.ts` they were most of the file's 11 s.

## Investigation

Paired runs, 4 workers, the four slowest waitFor-heavy backend files (296 tests): test time 20.2–20.4 s at 50 ms, 10.6–11.4 s at 5 ms, 11.9 s at 10 ms. The whole backend fast tier: 104.8 s of test time at 50 ms against 86.6–88.8 s at 10 ms, wall 37 s against 33–34 s. Testing Library's own `waitFor` was tried the same way on the six heaviest renderer files and made no difference (31.8–31.9 s against 32.2 s): it also re-checks on every DOM mutation, so its interval is rarely what it waits for.

## Decision

`test-wait-for.ts` (`pollWaitForFaster`) wraps `vi.waitFor` from both setup files and fills in `interval: 10` unless the caller passed one. Testing Library is left alone.

## Risks

Under fake timers vitest's `waitFor` advances the clock by `interval` on every check, the first synchronous one included, so fake time now moves 10 ms per check instead of 50. A test that counted on a 50 ms jump passes `interval: 50` itself. A long wait polls five times as often; each check is one cheap assertion, and the freed time is far larger. A test that relied on the 50 ms pause as an implicit delay would now check earlier; none did in the backend or renderer fast tiers.

## Alternatives considered

5 ms bought another ~1 s on the sample at twice the polling. Editing 455 call sites spreads a magic number everywhere and drifts the moment someone writes a new one.

## Update, 2026-12-24

Most conditions need only work that is already queued, so even 10 ms was mostly idle time. The wrapper now re-checks on up to 50 turns of the event loop before the first pause, and falls back to the 10 ms polling above. When it had to wait, it also lets pending file calls finish before it returns: several tests check something written just after the condition they wait for, and the pause used to cover that. The first check no longer advances fake time.
