# Option+key layout characters in the terminal

## Context

On macOS with a typographic keyboard layout (for example Birman), Option+Hyphen types `—`. In the embedded
terminal nothing was typed at all. Inputs and the prompt composer are plain text fields and were unaffected —
the key died in the terminal's ghostty-web input layer, not in an app shortcut or the native menu.

## The bug in ghostty-web

`InputHandler.handleKeyDown` (`node_modules/ghostty-web/dist/ghostty-web.js`) never treats a keydown with
`altKey` as printable:

```javascript
isPrintableCharacter(event) {
  return event.ctrlKey && !event.altKey || event.altKey && !event.ctrlKey || event.metaKey
    ? false
    : event.key.length === 1;
}
```

With Option held, the event falls through to the WASM `KeyEncoder`, and only the character is passed along
when it is ASCII:

```javascript
const utf8 = event.key.length === 1 && event.key.charCodeAt(0) < 128
  ? event.key.toLowerCase()
  : undefined;
const out = encoder.encode({ action: PRESS, key: mapKeyCode(event.code), mods, utf8 });
event.preventDefault();
if (out.length > 0) onData(out);
```

A layout-produced character such as `—` (U+2014) is non-ASCII, so `utf8` is `undefined`, and the encoder
returns zero bytes for `{ key: MINUS, mods: ALT }` without `utf8`. The event is still prevented, so the
terminal sends nothing and the browser default is suppressed too. Measured against the pinned
`ghostty-web-0.4.0-dev3.1` KeyEncoder:

- `encode({ key: MINUS, mods: ALT })` → `""` (0 bytes)
- `encode({ key: MINUS, mods: ALT, utf8: "—" })` → `—` (e2 80 94)

Option+Arrow and Option+Backspace are named keys, go through the encoder normally, and must keep working.
AltGr on Windows/Linux (Ctrl+Alt together) is already treated as printable by ghostty-web and is untouched.

## Decision

`getOptionCharacter` (`src/mainview/option-key-characters.ts`) reads the character macOS derived from the
active layout (`event.key`) on a macOS keydown when Option is held without Ctrl or Cmd, and returns it only
when it is a single code point (not a named key such as `ArrowLeft`, `Enter` or `Dead`).
`getTerminalKeyOverride` returns it ahead of the Shift/Ctrl overrides, so `TerminalView`'s existing
`attachCustomKeyEventHandler` sends it as plain text — the same extension point used for Shift+functional
keys (decision 011) and Ctrl+Backspace.

`TerminalView` keeps its tmux copy-mode history guard for that character but tells it the key is typed
text (`prepareInputForHistory(true)`) instead of calling `keyTypesText(event)`, which reads `altKey` and
would hand the character to tmux as a history command. The character is sent through `term.input("—", true)`;
the terminal's `onData` handler waits for a pending copy-mode exit before forwarding it, the same path any
other typed key takes.

## Risks

- Option+letter now types the layout character (`∫` on the US layout) instead of nothing. It never sent an
  ESC-prefixed Meta sequence for character keys in this ghostty-web build, so no working Meta behaviour is
  lost; Option+Arrow and Option+Backspace keep their existing encoding.
- Dead keys still do nothing in the terminal: macOS reports `event.key === "Dead"`, which is not a character
  and is left alone. Composing accents in the terminal remains unsupported.
- If ghostty-web fixes its ASCII-only `utf8` gate upstream, the override is harmless: it sends the same
  character the fixed encoder would.

## Alternatives considered

- **Hardcode Option+Minus → `—`**: wrong for every other layout and for Option+letter; the character must come
  from the active layout.
- **Patch ghostty-web's WASM core archive**: the archive is hash-pinned and rebuilt with Zig (`patches/ghostty-web`),
  far more than this one-line JS gate needs; `attachCustomKeyEventHandler` is the intended extension point.
- **Option-as-Meta setting**: larger surface (settings UI, i18n, persistence) and it would not type the layout
  character either.
- **Treat every `altKey` single character as text in `keyTypesText`**: breaks the tmux history guard on Linux,
  where Alt+letter is Meta and belongs to tmux.

## Key files

- `src/mainview/option-key-characters.ts` — `getOptionCharacter`
- `src/mainview/terminal-key-overrides.ts` — override order
- `src/mainview/TerminalView.tsx` — custom key handler; copy-mode guard treats the character as typed text
- `src/mainview/__tests__/option-key-characters.test.ts` — red/green through ghostty-web's real InputHandler and WASM encoder
