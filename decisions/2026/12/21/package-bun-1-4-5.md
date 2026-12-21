# Package Bun 1.4.5 on Electrobun 1.18.1

## Context

The packaged Bun 1.3.14 corrupts the JSC handle heap when a threadsafe `bun:ffi` `JSCallback` fires from a foreign thread (oven-sh/bun#33840, fixed by oven-sh/bun#31332 in 1.4.0). Electrobun runs the whole app in a Worker, so every window, webview, menu and bridge callback takes that path; it crashed a desktop host after ~38 h (h0x91b/dev-3.0#2538). Electrobun 2.x is a separate upgrade (<seq:2868>), so the bump has to work on Electrobun 1.18.1.

## Investigation

Bun 1.4 reimplements `bun:ffi` on an engine-native FFI (oven-sh/bun#35246). A C probe firing callbacks from a pthread, run on 1.3.14 and 1.4.5, found one break: a `FFIType.cstring` callback argument arrives as a JS string, and `new CString(string)` throws `ptr must be a number`. Electrobun 1.18.1 does that in 11 callbacks (renderer→bun RPC bridge, webview events incl. `dom-ready`, menus, tray, URL open, shortcuts, `getMimeType`), so an unpatched bump leaves the app without RPC.

Second break: `spawnSync` (Bun's and `node:child_process`'s) now waits for pipe EOF, so a child that leaves a background process holding its stdout blocks the caller until that process exits (`sh -c 'sleep 3 &'`: 0.0 s on 1.3.14, 3.0 s on 1.4.5). Of the 41 non-test call sites, one runs arbitrary code with a piped stdout: `dev3 statusline` runs the user's own statusline command, and a script that refreshes a cache in the background (`(update &)`) made every render wait out the 2 s timeout. It now writes stdout to a temp file (`runOriginalStatusLine`), reads at most 1 MiB of it, and never lets a failed cleanup (EBUSY on Windows while a background job holds the file) drop the status line. The rest are short probes or use inherited stdio; the Windows swap e2e hung on the same thing and was fixed the same way.

Unchanged on 1.4.5, measured on macOS arm64 only: pointers stay numbers and `toArrayBuffer().slice` works in a Worker (Linux and Windows pointer types not probed directly; the Windows app launch covers window and webview creation); a `cstring` callback returning `ptr(buffer)` (`getMimeType`, `getHTMLForWebviewSync`) still marshals; `cstring` symbol returns read with `toString()`; reassigning `Bun.spawn`/`Bun.spawnSync` in a strict ESM Worker, and the real `harness-worker.ts` loads and heartbeats; Electrobun's FFI contract tests; `bun install` with and without `--frozen-lockfile` leaves `bun.lock` byte-identical (adding a dependency not tried); the bare-`bun test` guard; a `buildBunReportTrace` link has the same layout as Bun 1.4.5's own crash link and `Bun.revision` is still the full sha (bun.report itself not queried). Release-note behaviour changes checked against dev3 code: `Bun.spawn` throwing on an already-aborted `signal` (only `runSecretCommand` passes one, and it returns early when the signal is already aborted) and on `timeout: NaN` (every spawn timeout is a named constant); `child_process.spawn()` ignoring `encoding` (no caller sets it); `fetch` joining duplicate headers and erroring a fully buffered body on abort (spot-checked in review, nothing depends on either); `postMessage` transfer lists; stricter `new JSCallback` arguments. OS floors do not rise. The Windows live-parser `callback` mode, which failed on 1.3.14 (seq 1185), passed once on 1.4.5.

## Decision

`PACKAGED_BUN_VERSION = "1.4.5"` (`src/shared/native-terminal-runtime.ts`) feeds `build.bunVersion` in `electrobun.config.ts`, the ConPTY package fixture and every workflow `bun-version` pin (`workflow-bun-pins.test.ts`). `MINIMUM_WINDOWS_CONPTY_BUN_VERSION` stays 1.3.14: it is the ConPTY floor, not the pin, and `electrobun-config.test.ts` keeps asserting pin ≥ floor. `patches/electrobun@1.18.1.patch` adds `ffiCStringToString`, the helper upstream Electrobun 2 introduced for the same break (blackboardsh/electrobun `e44a7bc8`), and routes every `cstring` callback argument through it; it accepts both a string and a pointer, so the patch is correct on 1.3 and 1.4. `electrobun-config.test.ts` fails if a future Electrobun bump drops it.

## Risks

Bun 1.4 is a Zig→Rust rewrite; the full test suite and the packaged-runtime proofs are the gate. macOS/Linux packages are only built, never launched, in CI, and no macOS window smoke was run for this change. The same crash class is still open against 1.4.3-canary (oven-sh/bun#41857: threadsafe callbacks plus Workers), so 1.4.5 removes the known #33840 race but may not end heap corruption; `decisions/2026/12/09/keep-host-stderr-and-crash-reports.md` keeps the evidence for the next one. A new `spawnSync` with piped output must never start something long-lived; use `Bun.spawn` or a file/inherited stdio. A future Electrobun 1.x bump must regenerate the patch.

## Alternatives considered

- Bun 1.5.0 (released three days earlier): newest, but no point release yet; the issue asked for 1.4.x.
- Raising `MINIMUM_WINDOWS_CONPTY_BUN_VERSION` to 1.4.5: one line, but it would turn the pin into a fake ConPTY floor.
- Waiting for Electrobun 2.x (<seq:2868>): it pins Bun 1.4 natively, but it is a much larger migration and leaves the crash shipping until then.
