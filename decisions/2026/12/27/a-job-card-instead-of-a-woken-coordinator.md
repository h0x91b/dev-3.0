# A job the user gives in plain words is a card in its coordinator's chat, and wakes no model

> Superseded in part on 2026-12-28 by `decisions/2026/12/28/a-real-coordinator-from-the-first-screen.md`: the coordinator gets a real first message, starts the job itself and tells its result. The card stays.

## Context

The first screen for newcomers ends in one sentence: what he wants done. The user decided that this opens a coordinator for the folder, with that sentence as its first job. As coordinators work today, that costs model calls before anything happens, a launch dialog, and a second chat to get lost in. A coordinator makes 3 model calls for one message from a task (median of 1,748 stored turns).

## Decision

- `coordinator-jobs.ts` creates the coordinator and the job itself, or uses the folder's live coordinator. No model is called for the start, a question or the result.
- The coordinator starts with no message (`Task.quietStart`). Its brief goes in the system prompt, because there is no first message to carry it.
- The job is an ordinary task below it, marked `Task.coordinatorJob`. The card is read from the task and its conversation each time. Nothing about the card is stored, so it cannot disagree with the task.
- When the user writes to the coordinator, its prompt lists the last five jobs with their state, files and answer, quoted as information.
- The job's description is the user's own words, so the job is led by the user: its questions reach him at once, not the coordinator's model first.
- A job below a coordinator runs on dev3 Agent whatever the default agent is. A terminal agent's questions and answer cannot reach the card.
- Giving a job starts it: that click is the launch approval, and the card offers Stop. There is no proposal to confirm. A job moved back to To Do offers Start, and it starts only tasks marked as jobs.
- No coordinator possible: the job runs as a plain task on the default agent.

## Risks

- The job list in the system prompt changes when a job moves on. That re-sends what follows it, once per user message at most.
- Two jobs in a plain folder can write over each other. The next job should wait for the first; not built yet.
- Both task fields are additive. An older build shows an ordinary coordinator and an ordinary task. Its coordinator then lacks the brief until the newer build runs it again.

## Alternatives considered

- **Let the coordinator's model create the job:** 6 or 7 extra calls for a job of 4 to 6.
- **Store cards in the chat's session:** a second copy of the task's state that must be kept in step.
- **A handoff note to the job, as other started tasks get:** it says an agent started it, which is false here and would send its questions to the coordinator.

## Added the same night: states that must be true

- **The coordinator's card follows its jobs** (`coordinator-card.ts`): Has Questions while a job waits for the user, Agent is Working while one works, Your Review after. Its own turn, question or failure wins. Coordinators without such jobs keep today's behaviour.
- **A result on screen counts as seen.** In a folder of the user's own the job is then completed, because nothing is merged or removed there. A job in a worktree or a managed folder keeps its place: completing it would delete that folder.
- **One job at a time in a shared folder.** A later one waits in To Do (`coordinatorJobWaits`) and starts when no job works or asks there. "Start now anyway" skips the wait. The start is the user's earlier yes, so nothing asks again.
- **No notification for what is on screen:** a job's question or failure sends none while its coordinator's chat is open in the focused window. The badge stays.
