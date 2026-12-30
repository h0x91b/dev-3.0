# A window an extension froze is replaced, and that extension is left off

## Context

`index.js` runs in dev3's own page. An endless loop in it froze the window at every launch, and nothing on the page could be
clicked. Page-wide CSS or a replaced global could blank it the same way. `DEV3_EXTENSIONS=off` cannot be set on a Dock start.

Measured on macOS with WKWebView and the `views://` scheme:

- **`loadURL` on a page that hangs does nothing.** 14 s later the page was still stuck.
- A second window opens and works, because it has a web process of its own. Closing the stuck one works too.
- A `localStorage` write made right before an endless loop is there for the next window, and after `kill -9` of the app.

## Decision

- **The menu replaces the window** (`replaceWindow`), new one first, and turns the extensions switch off. It does the same
  to a healthy window: the host cannot tell a blank page from a good one.
- **A tripwire names the culprit** (`src/mainview/plugins/tripwire.ts`). A note with the extension's id is written before its
  code runs and wiped after. A note older than 5 s that some other window left behind means that window froze.
  - One key per window: a healthy window must not wipe the note of a frozen one.
  - The next task of the page wipes the note too, so an interrupted render leaves nothing behind.
  - `SlotErrorBoundary` is the one place for components: a marker stands before and after the item, and React runs siblings in
    order in the render and in both effect phases.
- **Left off by code hash**, in local storage, until the code changes or the user switches the extension off and on.

## What `index.js` can still break

- A loop in its event handler, timer or promise freezes the window, and dev3 does not know whose it was. The menu item still
  gets the user out, with every extension off.
- Page-wide CSS or a replaced global (`JSON`, `fetch`, `Array.prototype`) can spoil or blank dev3's own screens. Same way out.
- A `useEffect` that sets state for ever burns a core without freezing, and nobody is told. A leak grows until the reload.
- It can send whatever the page shows anywhere: all of this is against faults, not against bad intent.
- The first freeze always happens. Only the next window or launch leaves the extension off.
- `Hard Refresh` still calls `loadURL`, so it does nothing to a frozen window.
- In a remote browser the mark is per browser, and the switch is on the desktop: it goes once the page was opened while the
  extension was off, or once its code changes.

The agent part has its own list in `a-broken-extension-is-paused.md`.

## Alternatives

- **Killing the web process**, then `loadURL`: works, but its pid is private API that Electrobun does not expose.
- **An iframe per extension**: a true wall, but it breaks the shared React and the board cards of today's API.
