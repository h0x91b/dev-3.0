# Date Claude usage by what each session proves

## Context
A person reset a subscription's limits on the provider's site. The menu kept showing the weekly limit at 99% and Auto kept skipping the account, although Claude Code had answered on it since.

## Investigation
`decisions/2026/12/16/claude-usage-window-order.md` treats a lower percentage with an unchanged deadline as a replay from a stale session, because the statusline carries no measurement time. A manual reset looks exactly like that. The 5h window passed because its deadline had moved, so the row read 5h 0%, 7d 99% under one age. An event whose every window lost was dropped with its time, so later answers did not refresh the age either.

The account number alone cannot separate a reset from a replay. One session's own history can: an idle session repeats its last numbers, and only a provider response changes them.

## Decision
`observeClaudeSession` (`src/shared/claude-usage-evidence.ts`) keeps, in the account dump, the last numbers and `cost.total_api_duration_ms` of each `session_id`. Each window is dated (`measuredAt`) on its own, when its number or deadline changes in its session. A new 5h number does not date a weekly one that stood still. A response is dated by its request's start, bounded by the session's previous event. `selectClaudeWindow` lets a provably newer window win, up or down, whatever its deadline. A dated window rejects an older or undated one while it is active. Two undated windows keep the 2026-12-16 rule.

A response that repeats a window's number is not proof for that window. It only refreshes the age when the account already shows the same number.

A missing window keeps its old value and its old date, and the menu then shows an age on each line. Nothing infers a weekly reset from the 5h window.

## Risks
- A reset is invisible until Claude Code next answers on that login. dev3 sends no probe.
- A new 5h number beside an unchanged weekly one is ambiguous: the response may have repeated the weekly number, or Claude Code may have kept an old one. The events are identical, so the account keeps its last proven weekly number. Two costs follow, both limited to an exact match of number and deadline. A session that held 0% before another one reached 99% cannot clear that 99% after a reset until its weekly number moves. And usage that returns to exactly the held 99% stays unseen by Auto until it moves or another session reports it.
- A session first seen with numbers proves nothing until they change. This happens once after the update for sessions already running, and after `/clear`. A new session's first answer always counts.
- A statusline event lost to the 250 ms lock and drawn again much later is dated too late, so an old number can win until the next answer.
- Two live processes of one resumed session share an id. The one with less API time is ignored until it passes the other.
- Auto still ages all windows of an account by the newest reading.

## Alternatives considered
- **Latest receipt wins.** An idle session would reopen a full account, or bring 99% back after a reset.
- **Treat a drop near zero, or a moved 5h deadline, as a reset.** An old zero from a stale session looks the same, and the 5h window says nothing about the week.
- **Wait for a second answer before believing a drop.** The reported case had one answer, so 99% would have stayed.
- **Let one changed number date the whole event.** It assumes a response always reports every window, which is unproven. Without that, an old 99% returns, or an old 0% reopens a full account, beside any new 5h number.
- **Let the person confirm a reset by hand.** Works for streams that cannot be told apart, but needs new UI; left as a fallback to discuss.
