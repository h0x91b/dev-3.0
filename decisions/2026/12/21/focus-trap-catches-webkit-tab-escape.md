# Focus trap catches a native Tab that leaves the dialog

## 1. Context

`useFocusTrap` (`src/mainview/utils/useFocusTrap.ts`) lets Tab run natively and steps in only when focus sits on its
own first or last tabbable. On macOS, WKWebView (the desktop shell) and Safari skip `<button>` elements on Tab unless
Full Keyboard Access is on (`AppleKeyboardUIMode` 0, the default); only text fields, textareas and native `<select>` are
visited. A dialog whose first/last tabbables are buttons therefore never hits the wrap branch, and the native move
lands on the board behind the dialog (seen in New Task: Shift+Tab from Project focused "Search tasks"). Issue h0x91b/dev-3.0#2651.

## 2. Investigation

Reproduced in a real system WKWebView: a Swift harness loaded the dev-server's web UI and sent native `NSEvent` Tab
presses, with `-AppleKeyboardUIMode 0` / `2` passed as an argument-domain override so the user's global setting was
untouched. Mode 0 skipped the button trigger and escaped the dialog; mode 2 visited buttons and stayed inside.
Chromium (agent-browser, Playwright) always visits buttons and cannot reproduce it. JavaScript cannot read the mode.

## 3. Decision

Keep the native move and catch an escape after it: on a Tab the trap did not handle, a capture-phase `focusin`
outside the dialog (not inside an overlay layer, not inside another live trap) is stopped and focus wraps to the
last (Shift+Tab) or first (Tab) tabbable. A `setTimeout(0)` check covers focus leaving the page, where no `focusin`
fires. Separately, New Task renders its attach button after the description in the DOM, so in browsers that do
visit buttons Shift+Tab from the description reaches the Project field.

## 4. Risks

The wrap target can be a button WebKit would not visit natively; focus still stays in the dialog and the next native
Tab continues from there. The outside element briefly holds focus; its `focusin` is stopped in the capture phase, so
React's `onFocus` there does not run, but a native `focus` listener on that element would.

## 5. Alternatives considered

Always moving focus programmatically through the trap's list: would make buttons reachable on desktop, but changes
Tab for every dialog against the platform's convention, and the file already records that a programmatic first Tab
loses `:focus-visible`. Detecting WebKit and treating only text fields as first/last: the keyboard mode is not
readable from JavaScript, so it would be wrong for Full Keyboard Access users.
