# Codex starts full-screen, with one setting for the terminal scrollback

## Context
Every built-in Codex preset passed `--no-alt-screen`, chosen in March 2026 to keep the terminal scrollback. Codex later learned to fold a finished turn to one line, but only in its own full-screen transcript. A user (Ittai Zeidman) reported that long Codex conversations were hard to follow because every command and its output stayed expanded.

## Investigation
Measured with a local fake model provider: Codex 0.177.1 and 0.177.4 (folding, scrolling, copying), 0.170.0 and 0.150.0 (older behaviour). 0.179.0 was only read as source.
- Folding is on by default (`tui.collapse_turn_details`), and works only without `--no-alt-screen`. 0.170.0 goes full-screen but does not fold; 0.150.0 stays inline either way.
- Recent Codex exits on an unknown `-c tui.*` key and on a repeated `--no-alt-screen`. So dev3 passes no new key and adds the flag at most once.
- Full-screen Codex owns the mouse. On tmux and on the native backend the wheel scrolls Codex's transcript, a click opens a folded turn, a drag copies (natively and through OSC 52 on tmux), and Shift+drag still quotes into the prompt. A message typed by dev3 is submitted while the transcript is scrolled, holds a selection or has a focused turn.
- tmux keeps no history for a full-screen program. What `capture-pane` returns above the screen is older: dev3's own launch command with the whole protocol text.

## Decision
- The presets in `src/shared/types/coding-agents.ts` no longer carry `--no-alt-screen`.
- `GlobalSettings.codexFullScreen` (Settings → Terminal → Full-screen Codex) is on unless it is `false`. When off, `codexAdapter.launchArgs` appends `--no-alt-screen` to every Codex launch and resume, except when the preset already has the flag or names `tui.alternate_screen`.
- Stored presets get no version bump, because a bump resets the args, name and model a user wrote. `withoutShippedScrollbackFlag` (`src/bun/agents.ts`) drops the flag only from a built-in preset whose args are otherwise exactly the shipped ones. Edited args and the user's own presets keep the flag. The merge is saved to `agents.json` like every other preset update.
- `dev3 peek` reads only the visible screen of a full-screen tmux pane. On the native backend it reads no screen at all, with or without this change.

## Risks
- ⌘F and `dev3 peek` see only the screen; Codex's own search is F3. `dev3 peek` shows the scrolled position when the user scrolled up.
- One wheel step moves one row instead of tmux's five. dev3's scroll speed slider and Codex's `/config` both change it.
- After Codex exits, the terminal shows only the resume command, not the conversation.
- While Codex's F3 search is open, a message from dev3 lands in the search field. The `Ctrl+T` transcript had the same hole before.
- On the native backend Codex copies to the clipboard of the machine it runs on. A browser on another machine needs Shift+drag there.
- An older dev3 that shares `agents.json` then launches those presets full-screen too, and it has no switch.

## Alternatives considered
- Twice as many presets, inline and full-screen: a hundred rows for one yes-or-no choice.
- `tui.alternate_screen="never"` instead of the flag: an unknown value or key stops newer versions, and the flag exists in every version tested.
- A preset version bump: simpler, but it overwrites the user's own args.
