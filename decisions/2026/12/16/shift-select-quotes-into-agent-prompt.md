# Shift+select quotes the selection into the agent prompt

## Context
Users quote agent output back to the agent ("> what you said" + a comment). Selecting text in a task terminal already copies it: on tmux the renderer forwards the drag as SGR mouse reports, tmux selects in copy mode, `copy-pipe` emits OSC 52, the PTY server lifts it into the `osc52Clipboard` push. On the native backend ghostty-web selects and `copyTerminalSelection` copies. Neither tmux nor the native path knows that Shift was held: the renderer deliberately does not encode Shift into SGR reports.

## Investigation
Measured against Claude Code 2.1.348 and Codex 0.177.1 in a scratch tmux server:
- One bracketed paste of the whole quote: Codex shows it; Claude Code folds any paste with 3+ newlines or ~800+ chars into `[Pasted text #1 +N lines]`, hiding the quote.
- One bracketed paste per line (`"> line\n"`), even in a single tmux command list and for 25 lines: both show every line and leave the cursor on an empty line under the quote; nothing is submitted.
- A newline that reaches a shell outside bracketed paste runs the line: `> README.md …` truncates README.md. tmux 3.6 exposes no format for a pane's bracketed-paste mode, so the renderer cannot tell a safe pane from an unsafe one.

## Decision
The renderer remembers whether Shift was down at mousedown (`createSelectionQuoteGesture`, `src/shared/selection-quote.ts`) and claims the first copy of that gesture within 1.5 s of mouseup (30 s from the press if the mouseup is lost). Control characters are stripped from quote lines, so an app's OSC 52 payload cannot end a bracketed paste early. The clipboard copy is kept either way.
- tmux: the claimed OSC 52 text goes to `quoteTerminalSelection` → `quoteSelectionIntoAgentPane` (`src/bun/selection-quote.ts`). It targets the pane a hand-off would reach (`resolveHandoffPane`: the agent the user last focused, never a shell split while an agent lives), pastes one `paste-buffer -p -r` per line through `tmux.sendKeysGuarded` (refusing a pane whose program does not track the mouse, see Risks), leaves copy mode once if needed, then focuses that pane. It bypasses the pane-input seam on purpose: the seam merges consecutive text steps into one paste and caps a program at 8 stages / 5 000 bytes, which is exactly the single fat paste Claude Code folds.
- Native: a native view is one pane, so the renderer pastes the lines with `term.paste` only when that pane asked for bracketed paste (DEC 2004), and otherwise shows a toast. Shift also bypasses the app's mouse reporting there (as in most terminals) so ghostty selects: measured, Codex and Pi own the mouse on a native pane, and Codex copies its own selection straight to the OS clipboard without OSC 52, so the terminal never saw any text to quote. App repaints skip the stale-selection clear during that drag. tmux keeps forwarding the drag: there tmux or the app copies through OSC 52, which is claimed.

## Risks
`paste-buffer -p` brackets only for an app that asked for DEC 2004, and tmux exposes no format for it. Shells are where that bites, and two real cases hand one to the quote: the agent exited and its `keepShell` pane now runs the user's shell, or no agent is registered and resolution falls back to the active pane. Measured on 3.6a: stock macOS bash and zsh with `unset zle_bracketed_paste` both truncate `victim.txt` on `> victim.txt was changed` + LF. A denylist on `pane_current_command` cannot catch this: dev3 starts agents from a wrapper shell without job control, so every live agent pane reports `zsh` or `bash` too. So the guarded send requires that the pane's program track the mouse (`requireAppTracksMouse`: any of the `mouse_*_flag`s). Measured on a live server, every Claude and Codex pane has `mouse_any_flag=1` and every shell, split or dev server has 0. The check is ANDed into the same `if-shell -F` guard as the paste, so the program cannot change between check and send. Residual risks: an agent that does not track the mouse gets a "couldn't quote" toast, the safe failure. A mouse-tracking program that runs typed lines and lacks bracketed paste is still not caught; none of the agent CLIs is one.
Claude Code's fold thresholds are its internals; a release that also merges consecutive small pastes would bring the placeholder back. A single line over ~800 chars still folds.
On tmux an app that owns the mouse may select without copying (Pi copies nothing; Codex under tmux does emit OSC 52). The gesture then expires unclaimed, and the renderer says so in a toast instead of doing nothing.

## Alternatives considered
- Encode Shift into SGR and bind `S-MouseDrag1Pane` in tmux: tmux-only, and Shift arriving at the app changes what mouse-owning apps see.
- Shift bypass on tmux too: ghostty would select the raw client screen, across pane borders and without tmux history.
- Type the quote into the active pane through the renderer's own paste: no way to know whether that pane brackets pastes, so a stray shell split could execute the quote.
- Send the harness's newline key (Ctrl+J) between unbracketed lines: needs per-harness knowledge, and in a shell the same byte runs the line.
