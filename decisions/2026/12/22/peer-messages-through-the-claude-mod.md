# Peer messages reach a Claude session through the mod, or not at all

Superseded in part on 2026-12-23 by `decisions/2026/12/23/reply-reminders-end-by-explicit-resolution.md`: only a final reply with `--resolve <id>` marks a reminder (`resolvingMessageIds`), and one waiting in Claude's queue no longer holds the deadline back.

Superseded in part on 2026-12-24 by `decisions/2026/12/24/peer-messages-outside-tool-results.md`: a message no longer joins a running turn through `wait: false`, which put it inside a tool result. After Esc a waiting message keeps its place, and one submit can carry several messages.

## Context

`dev3 message` typed its text into the recipient's pane after a quiet window. Typing collides with drafts, menus and paste limits (#1495, #1608, #1642, #2281, #2342). Claude Code sessions started with dev3's mod ([send-to-claude-terminal-through-a-mod](send-to-claude-terminal-through-a-mod.md)) can take a message through Claude's own API instead.

## Investigation

Claude Code's types for 2.1.355 document `$.prompt.submit({ text, wait: false })`: it joins the running turn at its next step or starts one when idle. After Esc or Stop, Claude drops submits until the user types. No text limit is documented, and none was measured in a real session; the synthetic tests show only that dev3 itself passes its own maximum (80,000 characters) uncut.

A missing connection does not prove an older Claude: the mod may be switched off, still connecting or crashed. So the decision needs a second fact: how that process was started.

## Decision

- **Route** (`resolveClaudePeerRoute`, `src/bun/claude-peer-delivery.ts`): the live agent process's command line names dev3's mod folder, or it does not (`claude-mod-launch.ts`). Where it cannot be read (Windows, a failed `ps`), a note left per session at launch, or an existing connection, answers.
- **With the mod**: only the mod. No quiet window, no spill to a file, no typing. If the session does not connect within 8 s, refuses, or gives no answer, the sender is told so and nothing is typed.
- **Failed to get the mod**: a Claude new enough for it whose launch ended in `policy`, `cli`, `broken` or `unknown` (`modRefused`) is noted with that reason (`noteClaudeModLaunch`). Peer messages to it are refused with the reason, not typed. A version probe without an answer is `unknown`, not an old Claude. A column's review agent gets a session id of its own, so the same holds for it. The user's own text is still typed.
- **Without the mod, or not Claude**: the terminal path, unchanged. That is an older Claude, a wrapper or other program dev3 cannot add the flag to (`unsupported`), or a session started before this existed: those leave no note.
- **Who it covers**: messages from agents, from dev3 itself, and scheduled ones. Text the user writes in the app stays on the terminal path, because a peer submit reads as a plugin's words. `asUser` and `consent` are never set.
- **Outcome**: `started` is delivered; `queued` is held, and a later receipt settles the log row; `dropped`, `refused` and never taken are not delivered; `altered`, `failed` and silence are unconfirmed and never sent again. A late failure raises a badge on the recipient's card. If the Claude process ends with a message queued, the row becomes unconfirmed (`settleEndedClaudeSessions`, on the 30 s tick, from the receipts on disk). Where dev3 cannot tell whether the process lives (Windows, a failing `ps`), the row becomes unconfirmed after 10 minutes, without a badge; a late receipt still corrects it for 24 hours.
- **Reply reminders**: a reply that waits in Claude's queue only marks the reminder it answers (`answeredBy`). It ends once Claude read the reply; a lost reply lets it count on.
- **Order**: messages for one task line up until each is handed to its session (`takePeerTurn`).
- **Recovery**: a text its log row would cut is kept in a file until Claude confirms it. A scheduled message keeps its id, so one Claude already took is not repeated after a dev3 restart.

## Risks

- The tests run the generated mod against a stand-in for Claude's API. No live session has confirmed drafts, open dialogs, or the size of a message.
- Where the process cannot be identified (Windows), a long turn can show a waiting message as unconfirmed before Claude reads it. The late receipt puts it right; nothing is sent twice.
- Two dev3 versions side by side share `~/.dev3.0/bin/dev3`. If the older one started last, that command lacks the mod's calls, and a new Claude launched then gets no peer messages (`cli`) until the installed dev3 is updated and opened, and the agent restarted. A `bun run dev` build never replaces that command, so beside an older installed dev3 it always hits this. Typing was considered for this case and rejected: it would put drafts and permission prompts of a new Claude at risk again. The refusal tells the sender how to recover.
- One launch check that timed out costs a session its peer messages until its agent is restarted. Typing instead would bring back the draft collisions, and the refusal names the cause.
- A session whose mod is broken gets no peer messages until its agent is restarted. That is deliberate: the refusal says so.

## Alternatives considered

- **Fall back to typing on failure.** Rejected: after an unknown outcome it would send twice, and after Esc it would override the user's stop.
- **Decide by the installed Claude's version.** Rejected: a session outlives updates, and the version on PATH may not be the one running.
- **Decide by the connection alone.** Rejected: a switched-off mod would look like an older Claude and be typed into.
