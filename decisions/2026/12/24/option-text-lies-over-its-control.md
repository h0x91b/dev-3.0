# An option's text lies over its control, so a reference in it is a neighbour

## Context
Task and PR references in a dev3 Agent question must be clickable everywhere, its options included. An option is a radio label or a button. A chip inside one is a control in a control: invalid HTML, one confused accessible name, and browsers disagree about which of the two a key presses.

## Decision
- **With a reference in the text, the control is stretched under the text and the chip stays outside it** (`OptionLabel` and `OptionButton` in `src/mainview/harness/OptionText.tsx`). The text takes no pointer events, so a press on the words lands on the option; the chip takes its own and is the next Tab stop. An option without a reference keeps the plain `<label>` or `<button>`.
- The control is named by `aria-label`, the same text with the reference as its chip reads (`plainRefs`).
- **Where no link can stand, the reference reads as its chip does:** `seq:115`, not `<seq:115>`. That is a tab, an accessible name, a tooltip, an OS notification.
- A parked approval's arguments stay verbatim. The user approves those exact characters.

## Alternatives considered
- **A chip inside the button that stops the event:** works with a mouse, breaks for the keyboard and screen readers.
- **Plain text in options with the links listed beside them:** no nesting, but the reader has to match two lists.
