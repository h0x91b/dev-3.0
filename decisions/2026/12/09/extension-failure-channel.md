# Extension failures: one renderer → bun channel, kept in memory

## Context

Before slots open to third-party extensions, their failures had to be reported (`docs/extensions-platform.md`,
opening-track preconditions). They went only to `console.error`: a render crash of an extension item vanished, and
an `apply()` that threw after load (a plugin injecting `board` starts only when a board opens) left the extension
**Active** with no console line, because Cordis logs a plugin's errors to its own logger, which has no exporter.

## Investigation

Cordis (`4.0.0-rc.11`) catches a failing `apply()` in `Fiber._reload`, calls `ctx.logger.error(reason)` and then
fails the fiber. Every logger message carries `fiber: WeakRef<Fiber>`, and `ctx.logger.exporter()` is public API. At
the moment of that log line the fiber's state is still `LOADING`; it passes `UNLOADING` before reaching `FAILED`,
so the state cannot be read a microtask later.

## Decision

- `src/mainview/plugins/runtime.ts` owns the channel: `reportExtensionFailure` (console line, once per distinct
  failure per load, then the `reportExtensionFailure` RPC) and `reportSlotItemFailure` for slot hosts. Every
  `SlotErrorBoundary`, the menu-row resolver and each slot's own once-per-item logger call it; it is a no-op for
  `builtin:` items and ids no known extension owns (the guard keeps every extension item under its own prefix).
- A logger exporter on the app root attributes errors to the owning extension by walking the message's fiber up.
  Logged while the extension's own top fiber is `LOADING` means `apply()` threw: kind `apply`, and the extension is
  unloaded as failed. Anything else is kind `effect` and leaves it running. Load-time throws still surface through
  `await fiber` in `loadExtension`, whose wrapper fiber is not yet matched, so nothing is reported twice.
- Bun keeps the state **in memory only** (`src/bun/extension-failures.ts`): per extension the current failure
  (cleared by `reportExtensionLoaded`) and the last 20 events, an identical repeat collapsing into a count; at most
  200 extensions. `getExtensionFailures` serves it; every change is pushed as `extensionFailuresChanged`.

## Risks

- A failure is gone after an app restart. Accepted: it describes code that ran in that session, the next launch
  loads it again, and every reader (Settings, a future `dev3 extension status`) talks to the running app.
- One window's clean load clears a failure another window reported. Rare (one desktop window plus remote browsers)
  and the history keeps it.
- The exporter relies on Cordis logging before failing the fiber and on the `LOADING` state at that moment; a Cordis
  upgrade that changes either breaks `apply` detection, which `plugins/__tests__/extension-failures.test.tsx` catches.

## Alternatives considered

- **A new file next to `extensions-state.json`.** Survives restarts, but needs a lock and writes on a renderer's
  crash loop, shows stale reasons for code that may already be fixed, and adds an on-disk format other versions must
  tolerate. Rejected for now; the in-memory shape is what a file would hold, so adding one later is additive.
- **Watching `internal/status` for `FAILED`.** Gives the state but not the error, so it needs the logger anyway.
- **Keeping failures only in the renderer.** No CLI could read them, and a remote browser would not see the desktop's.
