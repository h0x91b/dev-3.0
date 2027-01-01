# A task's one open topic takes its question, and a dismissed one leaves no trace

Supersedes in part `decisions/2026/12/24/coordinator-topics.md`, `decisions/2026/12/27/topics-by-meaning.md` and `decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md`.

## Context

A coordinator discussed a task in a topic, then asked about the same task without naming the topic. The question opened a second topic and split one discussion. Once questions share a topic with other talk, dismissing one may no longer archive that talk, and words typed beside an answer may be about something else.

## Decision

- **Where a question goes** (`onAskUser` in `src/bun/harness/conversation.ts`): with no `topicId` it joins the task's one open topic, also when it is passed on for a task. With several open it is refused with their list. With none, or for a question passed on about another task or board, a new topic opens. `topicId: "new"` starts one unless the same words already wait for an answer. When a question joins a topic, the result names it, whatever ends the call; a repeat names only the question already open.
- **A dismissed or withdrawn question decides nothing** (`src/bun/harness/discussions.ts`): a topic reopened only for it closes again unless it moved on. An agent message that only asks or tells while a question is open sets no turn. If it answered the user's message and all those questions end unanswered, that answer goes too: the message waits again and blocks closing, unless a later reply there stands.
- **Words beside a passed-on answer are held** for the coordinator when the topic holds other talk (`otherTalk` in `src/bun/harness/passed-answer.ts`). An answer without words goes to the task at once.
- **Ask again in a closed topic opens it** (`retryDiscussion` in `src/bun/harness/conversation.ts`), as writing there does. Nothing goes out of a closed topic, so the button did nothing before.

## Risks

The coordinator sorts more held words by hand. A topic without a task number never matches, so a question about its matter still opens another one. Topics archived by a dismissed question in older ledgers may come back, because the rule reads the same records anew.

## Alternatives considered

- **Take the newest of several open topics**: a wrong guess mixes two matters, and the agent knows which one it means.
- **Store the status before the question and restore it**: it loses what the user wrote meanwhile. The fold asks which records still count instead.
