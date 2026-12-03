# <pr:2468> Second-review follow-up

## Changes by review item

1. **POSIX saved-server adoption:** macOS/Linux now discard stale owner records and their private launch scripts when `/api/info` cannot be reached or returns a non-authentication error. HTTP 401/403 still fails closed and preserves the record. Windows process-identity handling is unchanged. Tests cover resumed sessions, task cleanup, unexpected responses, and both authentication statuses.
2. **Verified quit gate:** removed the gate module and its test. Confirmed quit and the skip-dialog path now call global cleanup synchronously; the gate-only failure notification and log text are gone. The normal quit-confirmation dialog remains.
3. **Setup watch bound:** restored the one-hour `MAX_WATCH_MS` cap for all launches. An OpenCode V2 launch now receives a localized informational toast if the watch expires before setup success, explaining that its initial prompt was not sent.
4. **Native pane exit (optional):** added a regression test confirming `handlePaneExited` requests native pane attribution with `includeDead: true`.

The existing OpenCode V2 changelog entry was updated in place. The server-lifetime decision record was updated to describe POSIX stale-record handling.

## Verification

- `bunx vitest run --config vitest.config.bun.ts src/bun/__tests__/opencode-server.test.ts src/bun/__tests__/setup-failure-report.test.ts src/bun/__tests__/rpc-handlers.test.ts src/bun/__tests__/native-agent-attribution.test.ts src/bun/__tests__/model-sidecar-quit.test.ts src/bun/__tests__/mojibake-guard.test.ts` — passed, 1,115 tests.
- `bun run lint` — passed.
- `bun run test` — mainview passed (8,775 tests), CLI passed (1,107), backend passed 9,572 with 5 skipped and one unrelated timeout in `board-operations-parity.test.ts`. That file passed on its own (14 tests); the concurrent-suite timeout appears environmental. An earlier run while the QA server was consuming CPU had multiple unrelated 5-second timeouts; the watcher timeout test was also adjusted to avoid advancing hundreds of thousands of fake timer ticks.
- `bun run test:full` — not run locally, per repository policy.
- Manual UI QA — started the task's seeded dev server, opened it with streamer mode, and displayed the localized timeout toast; the toast rendered correctly. The browser console logged repeated WebSocket close/error warnings during the remote-mode session. Screenshot: `/tmp/opencode/opencode-timeout-toast.png`. The server and browser session were stopped afterward.

## Draft reply to the maintainer (not posted)

Thanks for the second review. I addressed the three requested changes: POSIX adoption now drops stale ownership when the saved endpoint cannot be verified, while 401/403 remains fail-closed; the verified-quit gate and its dedicated test/notification have been removed in favor of synchronous global cleanup; and setup watches again stop after one hour, with a localized notice when an OpenCode V2 setup has not succeeded and its initial prompt was therefore not sent. I also added a regression test confirming native pane-exit handling looks up dead panes with `includeDead: true`. The focused backend suites passed (1,115 tests), and `bun run lint` passed. `bun run test` had one unrelated timeout in `board-operations-parity.test.ts` under the concurrent run; that file passed when run alone (14 tests). I have not pushed changes or posted this response.
