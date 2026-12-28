# The first screen's Start wakes a real coordinator with the user's own words

> Changed in part the same day by `launch-dialog-from-the-second-job.md`: from the second job on a launch dialog follows, and a ready example that names work is started by dev3, not by the model.

## Context

Start used to open a coordinator that never had a turn: dev3 drew the job's card and called no model (`2026/12/27/a-job-card-instead-of-a-woken-coordinator.md`). On his first walk the user found that this window is not a coordinator: nobody answers in it. He asked for a real one, on the account just connected, told everything that was typed.

## Decision

- **The words are a real first message.** `askCoordinator` creates the coordinator with them as its description, and they are filed as the user's own (`origin: "user"`), not as a launch prompt. That matters: `start_job` accepts only words the user wrote. A folder that has a coordinator gets them as a message there.
- **The coordinator starts the job itself**, with `start_job`. Start is the user's yes, and the quoted words prove it, so no launch dialog follows. The tool is there for every coordinator the first screen opened, in a repository too. Any other coordinator keeps the launch dialog.
- **The first answer of a job wakes the coordinator once** (`bringResult`). The inbox id `job-result-<task>` makes a second delivery impossible. It arrives as the job's message, so nothing in it counts as the user's words. A failed or stopped job wakes nobody: its card says why and offers the way out, and a failed account would fail the coordinator too.
- **Questions stay in the chat.** Its rules (`first-coordinator.ts`) say: answer questions about the folder or a result itself, start a job for work, name no git, branch or command. The folder's top level is listed, so examples can name real files.
- **One quote starts one job in a message.** A turn sent again after a failure may word the job differently, but quotes the same words.
- **The card keeps the state, the coordinator tells the result.** The job's own answer opens under "See how it was done".
- **Every dev3 Agent coordinator has its whole brief in the system prompt on every turn**, whatever way it became one. This settles what `2026/12/23/coordinators-work-by-task-priority.md` left open: a compaction or a move to another chat lost the brief for good. The text comes from the project, then Settings, then the built-in one, and stays the same between turns, so the provider cache holds. A description that starts with that very text is sent without it.

## Risks

- One job costs the coordinator about three more model calls than before: start, "it has started", the result.
- Which way the coordinator goes is up to the model. Tests prove what it is given and what is refused, not what it chooses.
- The brief is about 1,800 tokens in each coordinator call, mostly read from the cache. A coordinator whose description was edited has it twice.
- After dev3 restarts, a first turn that is sent again cannot start a job by itself: the user's words are kept in memory only, so the coordinator asks.
- An answer that comes in while dev3 is closing may wake nobody. The card shows it, and the coordinator reads it with the user's next message.

## Alternatives considered

- **Keep the drawn card and add a greeting:** still nobody to answer a question.
- **Let dev3 start the job and tell the coordinator:** a question such as "what is this about?" would become a job.
- **Let the job write to its coordinator with `dev3 message`:** a model may forget it, and a newcomer would see a shell command.
