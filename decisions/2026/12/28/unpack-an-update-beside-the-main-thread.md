# Unpack an update beside the main thread, under another name

**Context.** Electrobun's `Updater.downloadUpdate()` ran `zig-zstd` and `bspatch` with `Bun.spawnSync` on the app's main thread. Every update found on Canary froze the window for 0.4 to 1.3 s. It also wrote straight to `<hash>.tar`, and any file of that name counts as a ready update: an unpack that failed, or an app killed in the middle, left a broken archive marked ready.

**Decision.** `patches/electrobun@1.18.1.patch` starts both with `Bun.spawn` and waits for them. The archive is unpacked to `<hash>.tar.partial` and renamed once it is whole. The rename is needed because the app can now quit during the unpack. Electrobun's own cleanup of `self-extraction` removes a leftover.

**Measured** with the real `Updater.ts` against a local server, macOS arm64, 480 MB archive: longest block of the event loop 407 to 944 ms before, 2 to 11 ms after, the archive byte for byte the same. A broken download was "ready" before and is refused now. Not run on Linux and Windows.

**Rejected.** An updater of our own on another thread: far more code for the same effect. Leaving it and unpacking only when idle: a forced update still freezes.

An Electrobun bump must carry this over, as `decisions/2026/12/21/package-bun-1-4-5.md` says of the rest of the patch.
