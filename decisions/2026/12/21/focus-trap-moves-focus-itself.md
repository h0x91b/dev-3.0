# The focus trap moves focus itself on every Tab

## Context
`useFocusTrap` used to let the browser perform Tab and only stepped in at its own first/last element. Under macOS's default keyboard setting (Keyboard navigation off, `AppleKeyboardUIMode=0`) WKWebView's native Tab visits only text fields and selects, so it jumped past a dialog's trailing or leading buttons and out of the dialog: Shift+Tab from New Task's Project field landed on the board's search box, and Tab from the last text field left the web view entirely (`document.activeElement` became `body`).

## Investigation
Reproduced in a real system WKWebView driven by native key events, with the keyboard mode overridden for the test process only: the old trap escaped in mode 0 and held in mode 2. A post-hoc `focusin` guard was tried and rejected: when the native move leaves the web view no `focusin` fires. A scripted `focus()` after a mouse click does not match `:focus-visible` in WebKit (Chromium does match); `focus({ focusVisible: true })` does in both.

## Decision
`src/mainview/utils/useFocusTrap.ts`: a document capture listener marks a Tab press as the trap's, and a window bubble listener, which runs after every component handler, calls `preventDefault` and steps focus through the ring (`stepFocus`) with `focusVisible: true`, skipping elements that refuse focus. A handler that already called `preventDefault` (the skill autocomplete accepting on Tab) keeps the press. A handler that stops propagation lets the native move happen; a zero-delay timer pulls focus back if it left the ring. Only `owningTrap()` answers a press: the innermost trap holding focus, else the newest, so a confirm portalled over a modal no longer fights it. Radio groups count as one stop, as natively. Result: buttons and links in dialogs are Tab stops in mode 0 as well; outside dialogs the platform setting still applies.

## Risks
A component inside a dialog that stops keydown propagation without moving focus gets the native move, then the timer's correction one task later. The ring is DOM order; positive `tabindex` is not honoured (it never was).

## Alternatives considered
Sentinel focus guards (`tabindex="0"` elements at both ends that bounce focus back): verified that WKWebView's mode 0 does stop on them, so they would catch the escape. Rejected because the trap would inject DOM into 40+ dialogs, the bounce target cannot know which element native Tab would have reached, and in mode 0 a dialog's buttons would stay keyboard-unreachable. Keeping native moves and wrapping on `focusin`: misses the web-view exit, see Investigation.
