# Restore fullscreen on the first live-renderer signal, and confirm it took

## Context

A macOS window that was fullscreen before an in-app update (or a quit) intermittently came
back windowed. The save side was never the problem: `~/.dev3.0/window-state.json` held
`"fullscreen": true` and every relaunch logged `Restoring window geometry {"fullscreen":true}`.
The restore itself (`win.setFullScreen(true)`) has hung off Electrobun's `dom-ready` since it
was added in July (#769), and was sent once, unconfirmed.

## Investigation

Thirty relaunches in one user's logs (2026-11-29 → 2026-12-12), read through the renderer's
own `renderer viewport` line (1678×1056 windowed, 1728×1084 fullscreen):

- 10 launches logged no `DOM ready` at all, while the renderer was demonstrably alive
  (`renderer heartbeat started`, RPCs, terminals). In every one the window stayed windowed
  until the user re-entered fullscreen by hand, 5 s to 7 h later.
- 19 launches with `DOM ready` reached fullscreen 0.7–1.9 s after it.
- One (2026-12-12 04:35) logged `DOM ready` and still stayed windowed: the single toggle was
  dropped. Electrobun upstream later queued fullscreen requests because AppKit ignores a
  toggle that lands mid Space transition; 1.18.1 toggles once.

Electrobun's `dom-ready` is the page's `load` event relayed over a `setTimeout` + FFI bridge
(`dist/api/bun/preload/events.ts`), so a slow subresource or a lost bridge message loses it.
Why it goes missing on those launches is not established. The misses predate #2509 (Dec 1,
Dec 4, Dec 7) and the update path (#2509, #2557) still flushes state through `before-quit`;
neither caused this.

## Decision

`createRendererSignals` (`src/bun/renderer-signals.ts`) turns `dom-ready` and the window's
`rendererHeartbeat` into two once-gates, used by `createAppWindow` (`src/bun/window-manager.ts`):

- **up** = the first of either. The fullscreen restore runs here, through `restoreFullScreen`
  (`src/bun/fullscreen-restore.ts`): ask, check `isFullScreen()` 1.5 s later, ask again, at
  most 5 times, stop on window close, log `Fullscreen restored` / `Fullscreen restore did not take`.
- **painted** = `dom-ready`, or the heartbeat once `dom-ready` stayed missing for 8 s. The
  first heartbeat is sent at module evaluation, before React paints, so the first-paint resize
  nudge and the secondary-window frame re-apply keep waiting for `dom-ready` and take the
  heartbeat only as a late fallback. In field logs `dom-ready` trails the first heartbeat by
  0–1.7 s and came 7.6 s after window creation at worst.

Both signals prove a live webview, so the Windows WebView2 guard of
`renderer-readiness-desktop-launch.md` still holds.

## Risks

- A second toggle on a window whose first toggle is still pending but not yet visible in the
  style mask would take it back out. AppKit sets the mask early in the transition and the
  check waits 1.5 s, so this needs a transition slower than that.
- A user who leaves fullscreen within 1.5 s of a restore that took is put back once: the
  check sees a windowed window and asks again. A launch-time race, accepted.
- On a launch that loses `dom-ready`, the nudge lands 8 s late; the window stays usable meanwhile.
- The Windows renderer-readiness watchdog, Linux `disableGtkFrameSync` and dev DevTools
  auto-open still depend on `dom-ready` alone; the watchdog could hard-exit a healthy Windows
  launch if `dom-ready` drops there too. Left for a follow-up.
- Linux and Windows run the same code; Electrobun's `setFullScreen` there is unverified live.

## Alternatives considered

- Run the nudge on the first heartbeat too: it lands before React paints, so it may no
  longer cure the first-paint clip it exists for.

- Patch Electrobun's preload to emit `dom-ready` on `DOMContentLoaded`: touches a vendored
  dependency and still leaves the dropped-toggle case.
- A fixed timer after window creation: the original code already found the style mask is not
  reliably applied at creation time, and a timer says nothing about a live renderer on
  Windows, where resizing a dead WebView2 crashes.
- Retry on window focus only: fixes the missed `dom-ready` only after the user clicks the
  window, which is the manual fix the user is already doing.
