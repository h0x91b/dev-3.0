# Focus trap catches a native Tab that leaves the dialog

## 1. Context

`useFocusTrap` (`src/mainview/utils/useFocusTrap.ts`) lets Tab run natively and steps in only when focus sits on its
own first or last tabbable. On macOS, WKWebView (the desktop shell) and Safari skip `<button>` elements on Tab unless
Full Keyboard Access is on (`AppleKeyboardUIMode` 0, the default); only text fields, textareas, native `<select>` and
elements with an explicit `tabindex` are visited. A dialog whose first/last tabbables are buttons therefore never hit
the wrap branch, and the native move landed on the board behind the dialog (seen in New Task: Shift+Tab from Project
focused "Search tasks"). Issue h0x91b/dev-3.0#2651.

## 2. Investigation

Reproduced in a real system WKWebView: a Swift harness loaded the web UI and sent native `NSEvent` Tab presses,
with `-AppleKeyboardUIMode 0` / `2` as an argument-domain override so the user's global setting was untouched.
Mode 0 skipped buttons and escaped the dialog; mode 2 visited buttons and stayed inside. A review harness on the real
trap confirmed both escape paths are caught, including focus leaving the web view (the zero-delay timer's `focus()`
returns first responder to the web view). Chromium always visits buttons and cannot reproduce it; JavaScript cannot
read the keyboard mode. Such harnesses open windows and take keyboard focus: run them only where that is allowed.

## 3. Decision

Keep the native move and catch an escape after it. On a Tab nobody prevented, a capture-phase `focusin` that left
what owns the ring (the open panel if any, else the dialog; overlay layers and dialogs stacked above are not escapes,
a dialog underneath is) is stopped and focus wraps; a `setTimeout(0)`
check covers focus leaving the page, where no `focusin` fires. The wrap aims at the last (Shift+Tab) / first (Tab)
element native order stops on (`visitedByDefaultTab`), falling back to the trap's own ends, then to the container if
the target ignores `focus()`. Only one trap answers a Tab (`owningTrap`: the innermost holding focus, else the top one by a stamp taken at first
render, since layout effects register a child before its parent),
which also fixes a dialog portalled over another dragging every Tab to the inner one's first element. New Task renders
its attach button after the description in the DOM, so in browsers that visit buttons Shift+Tab reaches Project.

## 4. Risks

The escaped element briefly holds focus: its `focusin` is stopped in the capture phase so React's `onFocus` never runs,
but native `focus`/`blur` listeners do fire — a terminal behind a dialog may send a focus-in/out report to its PTY
(before this change it took focus outright). Unverified: whether the wrapped-to element shows `:focus-visible` after
focus came back from outside the page, where the previous active element was `<body>`.

## 5. Alternatives considered

Always moving focus programmatically through the trap's list (h0x91b/dev-3.0#2793): makes buttons reachable on
desktop, but takes over every Tab inside dialogs against the platform's convention with a larger diff, and the file
records that a programmatic first Tab loses `:focus-visible`. Detecting WebKit and treating only text fields as
first/last: the keyboard mode is not readable from JavaScript, so it would be wrong for Full Keyboard Access users.
