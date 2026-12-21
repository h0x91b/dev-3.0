# Independent dev3 conversations in a tmux task

## Context

The user wants to hand off work without replacing the running agent, splitting its panes or creating another task. The task's terminal metadata also drives resume and must remain readable by older builds.

## Investigation

A dev3 launch variant owns its task's terminal slot and uses the task id for every session, worker stream, queue and run lock. The main tmux pane lives at index zero and changing it rewrites launch settings.

## Decision

Keep the terminal task and its pane registry intact. Optional `Task.harnessChats` and `primaryChatId` describe the extra chats and who receives task messages. Only harness calls use a conversation key (`src/shared/harness-chats.ts`), with each ledger under `harness/<task>/chats/<id>`. Window session storage remembers selection and each added chat’s draft text across reloads. Attachments retain the existing memory bound. Promotion and handoff completion share the task's prompt ledger so one schedules continuation while late turn events check the current primary.

The selected model summarizes the existing handoff in a tool-free call outside its session. One hidden context message carries the summary into the chat. The renderer reads the complete summary separately and discloses missing or partial history.

## Risks

Older builds see the original terminal task and continue to route to its terminal. The new fields and directories are additive and existing harness sessions keep their locations. A failed or interrupted handoff leaves an independent chat and requires user input to proceed.

## Alternatives considered

Converting the task to a dev3 launch would orphan its terminal. Replaying the old conversation would mix authorship and repeat tool history. Routing on focus would let another window silently redirect a coordinator's messages.
