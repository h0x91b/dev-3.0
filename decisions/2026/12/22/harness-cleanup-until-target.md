# The dev3 Agent's context cleanup stays on until a reading at its target

Extended on 2026-12-22 by `decisions/2026/12/22/superseded-system-text-leaves-the-request.md`: a target under the system text and tool schemas pauses the cleanup at once.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/chatgpt-astra-token-window.md`: a model may name its own target (`HarnessContextLimits.target`); half the soft limit stays the rule elsewhere.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/harness-context-projection-after-edits.md`: with meter words version 7 the line right after a batch no longer predates it, it carries an estimate of the context after the edits. An estimate still never ends a cleanup.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/harness-agent-cannot-compact.md`: the compact tool and its guard are gone, the standing policy moved to `context_list`, and new lines use words version 6 (5 without naming compact). The cleanup itself is unchanged.

## Context

Coordinators crossed the 80 % soft limit, freed a few percent, landed at 76 to 79 % and went back to work, far above the 40 % target. The meter said "toward 40 %" only on lines at or above the soft limit, so the first small batch that crossed back under 80 % silenced the request.

## Investigation

- Start and stop were one number: `withMeters` added words only while `now >= limits.soft`. No state survived the line.
- Three standing texts told the agent to stop: `COMPACT_DESCRIPTION` ("plan one large manual cleanup", "no further cleanup until new work has filled the context again") and a declined `compact` ("do no further cleanup for this"). `context_edit` and `context_fold` promised that the next call's meter shows the result, but that line still reads the reply before the edit.
- Replayed through the real worker against a fake provider that counts what it is sent, with a scripted agent that cleans only while the newest line asks (`context-cleanup` in `contract-driver.ts`): the old host left it at 76 to 77 % for the rest of the session, this one took it from 81 % to 39 %.

## Decision

- `src/bun/harness/cleanup.ts` is a pure state machine: on from a reading at the soft limit, off at a reading at or under the target. An estimate never ends it. The target stays `cleanupTargetPercent` (half the soft limit); no setting was added.
- `limitsAtLines` (`meter.ts`) replays it over the session's **branch**, not the request, so it holds after the agent drops the reply that crossed the limit. Nothing new is stored: the state is each conversation's own, survives a restart, follows an edited message's branch, and renders a sent line the same again.
- Meter words version 5 say how much is left on every line while it is on, that the line right after a batch predates it, and once each that it is done or paused. Versions 1 to 4 keep their bytes. An open conversation takes version 5 from its next turn, and a crossing it already made still counts.
- It pauses with its reason after 3 batches in a row that lower the reading by under 2 % of the window, 12 batches in all, 6 replies without an edit, a `context_list` with too little left, or 3 replies without usage. The idle and too-little pauses lift with the next user message, twice at most without progress; the others at the soft limit again, or 5 points above the pause if that is higher; the usage pause with the next reading. A compaction of any kind ends it.
- The host only talks. It never blocks a call, edits the context, compacts, or holds an answer back; pi's compaction point, `/compact` and the compact guard are unchanged.

## Risks

- A real model may still ignore the words. The tests prove what the host says to a compliant agent, not that a model complies.
- While a cleanup is on, each call's line carries about 60 tokens it did not carry below the soft limit; the pauses bound that.
- Several batches mean several prompt-cache breaks where one had been hoped for. The words keep asking for large batches.
- Pause numbers are judgment calls, not measurements.

## Alternatives considered

- **Stronger wording only:** the words vanish exactly when they are needed.
- **A stored flag per session:** a second truth to keep right across branches, restarts and older builds.
- **The host clears old tool results itself:** blind truncation; only the agent knows what it still needs.
- **Compact at a missed target:** ruled out by the coordinator, as before.
