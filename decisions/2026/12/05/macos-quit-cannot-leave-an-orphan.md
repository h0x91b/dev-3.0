# A macOS quit cannot leave an orphan instance

## 1. Context

A reinstall quit the running app with an Apple event while its renderer was reloading after a long event-loop stall. The `before-quit` gate cancelled the quit and asked the window to confirm. No renderer answered, so the process stayed alive with no visible window. The new build started beside it, and both wrote the same `~/.dev3.0` and drove the same tmux socket for two days. A later `kill -TERM` hit the same gate and the process needed `kill -9`.

## 2. Investigation

- **Signals.** The packaged launcher installs no-op SIGINT/SIGTERM listeners and runs the app in a Bun `Worker`, which never receives process signals. Electrobun's native layer (`nativeWrapper.mm`, v1.18.1) sets both signals to `SIG_IGN` and adds libdispatch signal sources. Their handler calls the same `quitRequestedHandler` that `applicationShouldTerminate:` calls for Cmd+Q. So the app cannot tell a signal from Cmd+Q, and `installSignalQuitConfirmation` never fires on macOS, in `bun run dev` too. Reproduced on a dev build: `kill -TERM` logged "Quit intercepted" and the process stayed.
- **Gate.** The gate waits for the renderer with no bound. A dead, reloading or frozen renderer never confirms.
- **Second instance.** LaunchServices starts a second copy when the bundle at the same path was replaced. The Linux launch handoff (#2039) was gated to Linux.

## 3. Decision

- **Signals:** `src/bun/signal-quit-watch.ts` registers a kqueue `EVFILT_SIGNAL` filter for SIGINT and SIGTERM in the app worker through `bun:ffi`. A kqueue filter counts a signal even when its disposition is `SIG_IGN`, and the kernel records it when the signal is posted, before the native dispatch source asks for the quit. The gate reads the filter without blocking; a recorded signal marks the quit confirmed. Proven in a Worker under a main thread that ignores the signals (`test:signal-quit-watch-e2e`) and live on a dev build.
- **Gate:** each time the gate asks a window to confirm, it arms a watchdog: 15 s with a window open (`QUIT_DIALOG_ACK_TIMEOUT_MS`), 60 s when a window must reopen and load cold first (`QUIT_DIALOG_REOPEN_ACK_TIMEOUT_MS`). A window acknowledges when it shows the dialog (`ackQuitDialog`), or when a reopened window pulls the pending dialog. With no acknowledgement, the gate logs a warning and quits. A shown dialog keeps today's behavior: the user decides, or its own countdown does.
- **Second instance:** the launch handoff now runs on macOS too. A macOS peer takes over only for the same bundle path and the same build, because a replaced bundle keeps its path and an old build must not swallow the launch of a new one. The build string is `<version>+<commit>@<build time>`, so a build with an "unknown" commit still differs. A guest (`DEV3_TASK_ID`) or dev launch (`DEV3_FRESH_START`) declines without counting as a conflict. A peer of another install or build declines with its build. A peer from before this change answers "platform" (an older handoff) or "Unknown method"; on macOS both count as an older build. The newcomer then launches normally. It warns only about a peer that is a packaged stable or canary app: the peer's executable (`proc_pidpath`) sits in a `.app` bundle whose name does not end in `-dev`, and its `<pid>.meta.json` (written since #931) names no host task. A dev build, a `bun run dev` instance or a guest, of any build, is a deliberate extra and raises nothing. All conflicts go into one persistent warning that names the processes, and the other build by version and short commit. Nothing is ever terminated, as in #2039.
- **Asking peers:** the newcomer asks every peer at once and takes the first acceptor in peer order, so a launch waits at most one 1.5 s timeout however many peers hang.

## 4. Risks

- A packaged app that a task pane launched with a hand-built env (no `DEV3_TASK_ID`) counts as a desktop launch and raises the warning.
- If `proc_pidpath` fails or the peer exits first, no warning is shown. The check errs toward silence, because the warning tells the user to quit a process.
- Two same-build peers that both accept each raise a window, because every peer is asked at once. Two such peers on the same data are already the orphan state this change prevents.
- A stalled peer does not answer within 1.5 s and gets no warning.
- On macOS the accepting peer raises its window with `activateIgnoringOtherApps`, which cooperative activation (macOS 14+) may refuse for a background app. Measured on a quiet desktop, relaunching from Finder: the running copy came to the front in 9 of 10 runs. A miss looks like nothing happened; the Dock icon brings the window back.
- A same-build peer whose renderer is dead still accepts the handoff, so a relaunch only raises its dead window. Quitting it now completes (the watchdog), after which a launch starts fresh.
- The watchdog lives in the shared gate, so Linux and Windows get the same 15 s fall-through.
- If a window acknowledges the dialog and then reloads before the user answers, the quit is dropped, as before this change. Keeping the pending flag set would re-raise the dialog after a Cancel.
- A failed `ackQuitDialog` RPC leaves the watchdog armed, so the app quits 15 s later with the dialog on screen. The RPC is in-process; a failure is logged.
- A `dev3://` link that LaunchServices hands to a newcomer is lost when a same-build peer takes over: the newcomer exits before its `open-url` handler is registered. It needs a replaced bundle of the same build plus a link click during that launch.
- The notice is one-shot on the host, like the artifact freeze notice: the first window or remote tab to mount consumes it, and a reload does not bring it back.
- A renderer that is alive but blocked for more than 15 s loses the confirmation and the app quits. The user had asked to quit.
- Linux has the same native signal path (self-pipe to the quit handler); it is not changed here.

## 5. Alternatives considered

- **Patching Electrobun's native signal handler.** The dylib ships prebuilt; dev3 patches only the TypeScript `dist`.
- **Ending the older instance from the newcomer.** Against "nothing is ever killed"; the user decides from the warning.
- **A lock on the data dir.** Blocks legitimate dev and guest instances, as #2039 found.
