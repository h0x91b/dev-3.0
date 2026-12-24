# The user's click may type an offer into a terminal that has no direct route

Superseded in part on 2026-12-24 by `decisions/2026/12/24/type-the-users-click.md`: typing is now the first route, not the fallback, and a click waits for a free input instead of failing.

## Context

The inline task button copied its text for every terminal without dev3's Claude mod: older running Claude sessions, a failed or forbidden mod, and all other agents. Most terminals are in that group, so the button mostly did not send. The user reversed the copy-only rule on 2026-12-22 and accepted the risk that typed keys can land in the wrong place.

## Investigation

A check and a key are two steps, so no check makes typing safe; each only narrows the window. What dev3 can know: which process runs in the pane (not on Windows), prompts an agent's hooks reported (in memory, lost on restart), tmux's screen (the native terminal has none to read), and when the user last typed there. tmux acknowledges keys, a native host does not. An agent's prompt-submit hook is the only proof it took the text.

## Decision

- **Routes** (`toTerminal` in `src/bun/message-offers/service.ts`): the mod first. Keys only if there is no mod or it never asked for the text. Any unclear direct outcome is final, because typing after it could say the same thing twice.
- **Typing** (`src/bun/message-offers/terminal.ts`): literal text, a pause, then Enter, through the shared pane seam (`deliverPaneInput`); never a shell command. Bound to the pane, session and process the offer named. A new offer is needed if they changed.
- **Not typed**, with a reason and another try: the agent is gone, a prompt is open (hook or screen), a draft is visible, the pane is scrolled back, dev3 is typing something else there. Where the box cannot be read, keys after the last Enter count as a draft.
- **Checked again before Enter.** If a prompt opened, the user typed or the agent left, the text stays and Enter is withheld. The card says so and never types again.
- **Honest outcome.** "Typed, not confirmed" becomes "Sent" only when that session's own hook reports the text. The text is recorded as the user's prompt, not as dev3's.
- **Held peer messages wait** while the click types (`withPaneToType`), so the two never merge.
- **Scope**: the user's click only. Peer messages keep their own rules (`peer-messages-through-the-claude-mod`).

## Risks

- A menu that opens between the last check and the Enter, or one whose hook is late, takes that Enter.
- In the native terminal, a draft typed in another dev3 process, and a prompt opened before dev3 restarted, are invisible.
- Agents without a prompt-submit hook, and sends before a dev3 restart, stay "not confirmed".
- A mod that is dead but looks connected delays typing by up to 10 s.
- Windows without the mod still only copies: the pane may run a plain shell and dev3 could not tell.

## Alternatives considered

- **Keep copy only:** rejected by the user.
- **A confirmation before typing:** a second click for every normal send, and it proves nothing about the screen.
- **Clear the box first (Ctrl-U):** destroys the user's draft.
- **Queue behind the quiet window like peer messages:** the click would appear to do nothing for up to a minute.
