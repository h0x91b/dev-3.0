Partially superseded on 2026-12-27 by `decisions/2026/12/27/unsent-text-on-disk.md`. The stash is on disk with its images, not in `sessionStorage`.

# dev3 chat composer keys: Escape stops, ↑/↓ recall, ⌃S stashes

Superseded in part on 2026-12-23 by `decisions/2026/12/23/escape-interrupts-for-a-pending-steer.md`: with a steer of the user's pending, Escape interrupts the step for it instead of stopping the turn.

## Context
The user wanted the native dev3 conversation to behave like Claude Code's prompt: Escape stops a turn, ↑ walks back through what they wrote, ⌃S sets a draft aside. Plain ↑ in an empty box was already taken: it edited (rewrote) the newest message or took back the newest queued item.

## Decision
- **Escape** (`HarnessConversationView`, window keydown + `isStopEscape` in `harness/composer-keys.ts`) calls the composer's own `stop` through `stopRef`, so the button and the key share one run-scoped abort, sent once per run. It counts only when focus is in that chat, or on the page right after a click in it. It never fires through an overlay claim, a handler that already took the key, another field, a terminal or IME. It also never fires while a live approval or an `ask_user` question waits inside the run: stopping would throw that decision away.
- **↑/↓** browse `promptHistory`, which holds the user's own prompts only: no agent-message parts, dev3 envelopes or question answers. A recalled prompt is an editable copy; sending it sends a new message, never an edit. Browse state (`browses` in `HarnessComposer.tsx`) lives outside the draft memory, so the pre-browse draft, its attachments and caret come back exactly, and a reload falls back to that draft. Edit-last moved to ⌥⇧↑ (`harness-edit-last`; first ⇧↑, which is now the field's own text selection, `decisions/2026/12/22/composer-shift-arrows-select-text.md`); the pencil and tray controls are unchanged.
- **⌃S** (`harness-stash`, literal Control on macOS too) pushes the whole draft onto a per-chat LIFO stack (`harness/composer-stash.ts`); an empty box pops. After a successful send, steer or queue the newest stashed draft returns into the empty box, as in Claude Code. Bounds: 10 per chat and 32 MiB of images in total. Past a bound it refuses with a message and drops nothing. Text and pastes persist in sessionStorage; images stay in memory, and losing them on reload is said. While anything is stashed, `HarnessStashStrip` sits inside the box's top edge (not above it, where the Up next tray lives): count, the newest draft's first line, and either "returns after you send" or a Bring back button. A refused send restores nothing.

## Risks
Users with ↑ muscle memory for edit-last now get a copy instead; nothing is rewritten, so the failure is harmless. Auto-restoring a stash after a send can surprise; the strip says it will happen before the user presses Enter. The first version used a tiny hint under the box, and the user could not find their stash.

## Alternatives considered
Escape also stopping beside a waiting decision (rejected: one key would silently discard it). ↑ cycling edit-last first and then history (rejected: one key, one effect, and the brief forbids rewriting). Dropping the oldest stash when full (rejected: silent loss). Ctrl+S never auto-restoring (rejected: diverges from the Claude Code behaviour the user asked for).
