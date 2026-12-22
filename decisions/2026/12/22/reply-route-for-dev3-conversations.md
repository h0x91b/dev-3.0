# A dev3 task's own conversation is answered at the task's address

## Context

Every message a dev3 Agent task sent arrived with `<reply-unavailable>the sending agent's identity was not recorded</reply-unavailable>`, right under `<from-role>coordinator</from-role>`. Receivers read it as "unverified sender". It was false: the app had verified the sender.

## Investigation

`agent-addressed-messages-and-replies` (#2062) offers a reply command only when the source carries an `agent` or, since #2783, a `chatId`. `external-agents-in-dev3-tasks` (#2829) added a third proven identity, `dev3Agent`, and `wrapAgentMessage` was never taught it, so the proven sender fell through to the text for old records. Cross-project delivery was not involved: one board and the launch hand-off failed the same way.

## Decision

- `wrapAgentMessage` (`src/shared/agent-message-envelope.ts`) prints `<reply-with>` for `dev3Agent` too, without `--agent`. The task's address is exact there: a dev3 task takes no second chat (`assertActive` in `rpc-handlers/harness-chats.ts`), a joined terminal agent can never become its main agent (`main-agent.ts`), and `routesToHarness` sends `kind: agent` to its inbox.
- Chats of a terminal task keep `--agent dev3-<chat id>`, which does not follow a change of primary.
- `<reply-unavailable>` is gone. An unproven sender gets no reply command, and only the sender is told why (`replyUnavailable` in the CLI response). Proof, `speaksForTask` and `<from-role>` are untouched.
- `dev3-chat-envelopes.ts` still accepts the retired tag, because stored conversations contain it.

## Risks

A receiver of a message with no route sees only that the command is missing; the protocol text says that this means nothing about who sent it. If a dev3 task ever takes several chats, its own conversation needs an address of its own first. `src/bun/__tests__/reply-route.test.ts` runs the printed commands and pins today's guarantees.

## Alternatives considered

Softer wording of the marker: any remark about identity beside a role invites the same misreading. A handle for the own conversation: a new address format that older hosts refuse, for a destination that is already unambiguous. A task-level reply for unproven senders: may reach a sibling of the asker, the defect #2062 fixed.
