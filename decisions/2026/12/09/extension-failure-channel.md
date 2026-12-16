# Extension failures: one renderer → bun channel, kept in memory

## Context

Before slots open to third-party extensions, their failures had to be reported (`docs/extensions-platform.md`,
opening-track preconditions). They went only to `console.error`: a render crash of an extension item vanished, and
an `apply()` that threw after load (a plugin injecting `board` starts only when a board opens) left the extension
**Active** with no console line, because Cordis logs a plugin's errors to its own logger, which has no exporter.

## Investigation

Cordis (`4.0.0-rc.11`) catches a failing `apply()` in `Fiber._reload`, logs it, and the fiber goes
`LOADING → UNLOADING → FAILED` for good. The root's `internal/status` event (typed, public) fires for every fiber in
the tree, and `fiber.await()` then rejects with the error `apply()` threw, `cause` included. A first version
attributed logger lines instead (`ctx.logger.exporter()`), but an extension's own `ctx.logger.error("…")` while
starting was then read as a failed start and unloaded a healthy extension (review of PR 2546).

## Decision

- `src/mainview/plugins/runtime.ts` owns the channel: `reportExtensionFailure` (once per distinct failure per load,
  console line and `reportExtensionFailure` RPC together, at most `EXTENSION_FAILURE_HISTORY_LIMIT` non-fatal ones
  plus one "more followed" marker; a failure that unloads always goes) and `reportSlotItemFailure` for slot hosts.
  Every `SlotErrorBoundary`, the menu rows and each slot's own once-per-item logger call it; it is a no-op for
  `builtin:` items and ids no known extension owns (the guard keeps every extension item under its own prefix).
- `internal/status` on the app root: an extension's own fiber reaching `FAILED` is kind `apply` and unloads it; a
  child plugin's is reported and leaves it running. Reaching `ACTIVE` sends `reportExtensionLoaded`, so bun clears
  the current failure only once the plugin really runs, not when a board-injecting bundle merely imports. Logger
  lines are not failures. Load-time throws surface through `await fiber` in `loadExtension`, whose thenable wrapper
  is not yet matched as the extension's fiber, so nothing is reported twice.
- Bun keeps the state **in memory only** (`src/bun/extension-failures.ts`): per extension the current failure and
  the last 20 events, an identical repeat collapsing into a count; at most 200 extensions. `getExtensionFailures`
  serves it; each change pushes only that extension's record as `extensionFailuresChanged`.

## Risks

- A failure is gone after an app restart. Accepted: it describes code that ran in that session, the next launch
  loads it again, and every reader (Settings, a future `dev3 extension status`) talks to the running app.
- One window's clean start clears a failure another window reported. Rare (one desktop window plus remote browsers)
  and the history keeps it.
- Errors from a running plugin's effects or cleanup are not reported: Cordis only logs them, and a log line cannot be
  told from an extension's own diagnostic. They change no state, so the extension keeps working.
- Detection relies on Cordis emitting `internal/status` for child fibers and rejecting `await()` with `_error`;
  `plugins/__tests__/extension-failures.test.tsx` goes red if an upgrade changes either.

## Alternatives considered

- **A new file next to `extensions-state.json`.** Survives restarts, but needs a lock and writes on a renderer's
  crash loop, shows stale reasons for code that may already be fixed, and adds an on-disk format other versions must
  tolerate. Rejected for now; the in-memory shape is what a file would hold, so adding one later is additive.
- **A Cordis logger exporter.** Shipped first and reverted: any error-level log line looked like a failure.
- **Keeping failures only in the renderer.** No CLI could read them, and a remote browser would not see the desktop's.
