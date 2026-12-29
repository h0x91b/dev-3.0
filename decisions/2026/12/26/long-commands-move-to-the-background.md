# A bash call of dev3 Agent that takes long moves to the background by itself

> Superseded in part on 2026-12-29 by [short-background-commands-cost-no-call](../29/short-background-commands-cost-no-call.md): a call with `background: true` moves the same way after 10 s, or at once when the user writes.

## Context
A `bash` call holds the agent's turn until its command ends. In 374 real chats with 20,049 such calls, 406 ran over 2 minutes, and agents stood still for about 17 hours after that point. A message the user typed meanwhile waited too. At 1 minute 919 calls would move, and 513 of them end within the next minute, so the user chose 2 minutes.

[background-bash-commands](../24/background-bash-commands.md) had rejected this move, since the model waits for the answer it asked for. The result now says plainly that there is none yet.

## Decision
- **Every `bash` call of a chat runs in the command thread from its start.** A process cannot change its parent or hand its pipes to another thread later, so there is no move of the process: only the call stops waiting (`detach`). It is the same pid, log and time limit, counted from the real start.
- **Output** goes from that thread to the call's own over a `BroadcastChannel`, never through dev3's main thread; pi's own `bash` still shapes it. A transferred `MessagePort` does not work between two workers in Bun 1.3.14.
- **One owner decides.** The command thread answers `detach` with the output so far, or not at all when the command had ended. Then the call gets its ordinary result. So an end in the same moment is told once.
- **When:** after 2 minutes, or after 10 seconds while the user's own words wait (a message, a review, an answer, a discussion). Another agent's message moves nothing.
- **After it moved** it is a background command like any other: panel row, Stop, restart, a turn's Stop. It may pass the limit of 8, since it runs already; the next `background: true` is refused then.
- **Before it moved** it belongs to its turn, as ever: Stop and Abort kill it at once, and what it left running (`server &`) stays.
- **A codemode script's call never moves:** the script would take "no result yet" for a result.
- **Subagents:** nobody can wake one, and its last message is its result. So its turn does not end while a command of its own runs: it waits, gets the end as a message, and goes on. Its time limit still holds and ends what is left. It has `background_command` to look or stop, and still no `background: true`.
- **No new parameter.** An agent that needs the result ends its turn.

## Risks
- Every `bash` call starts about 15 ms later, and one failure of the command thread ends all of them.
- A restart the user asks for does not wait for a background command, so a long build that has moved is ended by it, where a turn's own call was waited for. The agent hears of it. Once such a restart waits, nothing moves any more: it would only be killed.
- On Windows every `bash` call now goes through the job object. `agent-commands.bun-e2e.ts` proves output, exit code, timeout, stop, the move and dev3's death there, in the packaged proof workflow (a `windows-latest` runner with Git Bash). A real user's machine, and the old WSL `bash`, have not been tried.
- The watchdog of a command must not carry the command's text in its arguments: `while pgrep -f name` in the command would find it for ever. The text goes in a variable.

## Alternatives considered
- **pi starts the command, and it moves later:** its pipes and its exit code stay with the chat's worker, which may be stopped or replaced at any time.
- **Restart it in the background:** loses the work, and runs side effects twice.
- **A subagent hands in its work and goes on when its command ends:** the parent would act on a half result.
