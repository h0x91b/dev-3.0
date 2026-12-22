# Shift+keypad Enter types U+0003 on macOS, so the composer swaps it at `beforeinput`

## Context

In the dev3 Agent composer, Shift+Enter on an extended Mac keyboard inserted visible boxes, and the sent message carried U+0003 characters.

## Investigation

AppKit's `StandardKeyBinding.dict` binds U+0003 (keypad Enter) bare, with Control and with Option. Shift is missing. Return with Shift still becomes a line break; keypad Enter with Shift falls through to `insertText:` with its raw character. Feeding an `NSEvent` (key code 76) to a real, never shown `WKWebView` reproduced it: `keydown` is `Enter` / `NumpadEnter` / location 3, the same as every other modifier, then `beforeinput` is `insertText` with `"\u0003"` where Return has `insertLineBreak`. Bare, Control, Option and Command keypad Enter already match Return.

## Decision

`useKeypadLineBreak` (`src/mainview/harness/keypad-line-break.ts`) listens for native `beforeinput` on the composer's textarea. An `insertText` whose data is exactly U+0003, outside a composition, is refused and replaced with `execCommand("insertLineBreak")`. That is the command Return runs, so selection, caret, undo and the single `input` event are the same. Send, steer and suggestion handling in `onKeyDown` is untouched.

## Risks

- `execCommand` is formally obsolete, but it is the only way to edit a textarea and keep native undo.
- Other text fields in the app have the same macOS behaviour and are not changed here.

## Alternatives considered

- **Handle `NumpadEnter` in `onKeyDown`:** a second place that has to know which modifiers mean "new line" on which device.
- **Strip U+0003 from the draft on change or send:** loses the line break and alters pasted text.
- **Splice the text through React state:** breaks undo and has to restore the caret by hand.
