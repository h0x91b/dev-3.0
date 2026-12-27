# A turn that a quit cut off goes on at the next start

Supersedes in part `decisions/2026/12/21/harness-turn-recovery.md` (a normal quit waited for the user, five-minute
limit), `decisions/2026/12/21/harness-crash-continuation.md` and `decisions/2026/12/26/every-interrupted-turn-goes-on.md`
(one try after a crash), and `decisions/2026/12/23/chat-images-of-a-mixed-turn.md` (a prompt with a resized image waited).

## Context

After Cmd+Q the user found six dev3 Agent chats stopped with "Write a follow-up". The rule of 26 December, that every
interrupted turn goes on by itself, never reached a quit: `recordHarnessShutdown` wrote a mark that told the next start to
leave the turn alone. Behind that mark were more limits a quit runs into: five minutes since the last activity, one
continuation per turn, and turns with an edited message, a resized image, a retried provider error or an open Run
question.

## Decision

- A quit still leaves a mark, now `quit`, and it means the opposite: dev3 ended on purpose, so nothing is wrong with the
  turn. It goes on however often the user quits. Old `shutdown` marks keep their old meaning.
- Any run this version starts carries `goesOn`: the next start goes on with it after any time, a quit, a kill or a power
  cut alike. A run an older dev3 left open keeps the five minutes, or an update would wake weeks-old chats at once.
- Without a mark (a kill or crash) the existing limit of three tries holds, so a chat that takes dev3 down cannot loop.
  A run that goes on and loses only its harness process still waits for the user after the second loss.
- A run that goes on notes its own points and what the runs before it took (`before`), so it can be cut off again, even
  before its first word.
- A point no longer has to match the session file exactly: a file that only grew since is the same conversation. Random
  kills hit the gap between a stored line and its point (1 of 48), and a steer the model had not answered had no point.
- The message to the agent names the calls without a result and asks to check their effect first. dev3 repeats none.
- While dev3 waits for Run nothing of the batch has run, so that turn goes on too and the agent asks again.
- `storedOnly` marks input that is only safe from the stored message (an edit, a note beside it): never sent anew.
- At the start such a card stays in Agent is Working. It moves to Has Questions only when the turn does not go on.

Unchanged: foreign code, a turn the user stopped, a closed or sleeping task, a changed worktree, history, account or
approval mode. A `/compact` that was cut off is not repeated: nothing was lost.

## Risks

- A command keeps running when only dev3 is killed. The message says that it may.
- After a long break the agent works on old assumptions about the outside world. It sees the time in its meter.

## Alternatives considered

- Drop the mark: then a quit counts as a failed try, and the fourth quit in one long turn would stop it.
- No limit at all: a chat that crashes dev3 at each start would do so forever.
