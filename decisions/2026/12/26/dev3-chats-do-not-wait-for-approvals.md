# dev3 Agent chats do not wait for destructive approvals

Partly superseded on 2026-12-30 by `decisions/2026/12/30/completion-requests-survive-a-restart.md`: a restart no longer loses a completion request, and the chat that asked is waited for again instead of told it is gone.

## Context

`dev3 task move --status completed` blocked for ten minutes, printed a line a minute and exited 25 while the request was still open. A dev3 Agent chat was then woken for nothing: 13 such exits in 48 chats over two days.

## Decision

A dev3 Agent chat proves itself with the env proof its commands carry, sends `detach`, and gets `{ pending: true }` as soon as the user is asked (`requestDestructiveApproval`, `src/bun/cli-socket/approvals.ts`). `approval-answers.ts` holds the wait and sends one message with the answer: declined, withdrawn, ended, failed, or approved for another task. Approving the asker's own task ends the chat, so nothing is sent. Rows of one bulk call come back as one message. The request, its dialog, joining and withdrawal are unchanged. A terminal agent, or a caller without a valid proof, keeps the blocking call: nothing could wake it.

Requests live in memory and a restart loses them. The blocked command used to die with the app and was asked again; a finished turn is not. So the asker's task keeps `awaitedApprovals`, and boot tells the chat that its request is gone. An entry of another live dev3 process is left alone.

Both merge notices now say what the start message says: the task's own agent requests completion. dev3's own offer stays as the fallback, and a pending request already absorbs it (`completionAskAbsorbsMergeOffer`).

## Risks

A crash between the message and clearing the record can add one false "the request is gone". It is harmless: a repeated request joins or reopens the dialog.

## Alternatives considered

Exit 0 on the ten-minute timeout: still a blocked turn and a wasted wake. Running the command in the background from the prompt: the same wake, and the minute lines come back as output.
