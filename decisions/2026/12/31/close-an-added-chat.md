# Closing an added Bobr chat

## Context

Chats added with "+ Agent" stayed in the tab row until the task was completed. Many readers walk `Task.harnessChats` (message targets, wake, reopen, teardown, watches, counts), in every installed dev3 version that shares `~/.dev3.0`.

## Decision

- `closeHarnessChat` (`harness-chats.ts`) stops the chat, then takes it out of `harnessChats`. No reader needs to know about closed chats, older versions included, so nothing wakes one or delivers to it. Its PR watches go with it.
- The conversation stays on disk under `harness/<task>/chats/<id>`. A task whose chats are all closed keeps an empty `harnessChats`, so deleting or moving it still takes the folder.
- The host decides whether work would be cut off (`holdsWork`: a turn, subagents, background commands, a handoff, a retry, queued messages, an open question or approval). The page adds unsent text. An idle chat closes without a question.
- If something does not stop, or another dev3 runs it, the close fails and the chat stays open.
- The primary chat has no close and the host refuses it, checked again in the write that removes the chat. Handing the role on by itself would start a turn in an agent the user did not pick. "Make primary" on another tab is that choice.
- The other chats keep their numbers: `HarnessChat.number` is written when a neighbour closes. Without it, closing "Bobr 1" would rename "Bobr 2" to it.

## Risks

A closed chat cannot be reopened from the app. An older version that deletes a task whose chats were all closed leaves their folder behind, and it numbers tabs by position.

## Alternatives considered

A `closedAt` mark on the chat: every reader would have to skip it, and an older version would show and wake the chat. Deleting the conversation: one click would lose it for good.
