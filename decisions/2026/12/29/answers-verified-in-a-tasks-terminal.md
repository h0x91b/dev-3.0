# A coordinator settles a question with words typed in a task's terminal

## Context

The user often answers a coordinator's question in the task itself. `settle_question` read the coordinator's own chat only, so such a question could only be withdrawn.

## Investigation

- Claude and Codex transcripts mark text dev3 typed for another agent as the human's, often with no dev3 envelope. A transcript alone is no proof.
- The message log's `origin: "user"` rows without a `messageId` are written by the prompt-submit hook for prompts dev3 did not type. They say who typed, but keep a 240-character preview only.

## Decision

Both must agree (`src/bun/terminal-words.ts`): the log row says who typed, a transcript record of the same task with the same preview within two minutes gives the text. `settle_question` takes `inTerminal`, only for questions whose topics are about one same task. Refused: words dev3 sent to the task, messages that open with a tag, `<pasted_content>` blocks, one or two words, a message with no log row (typed while the agent worked, or no hook), a task number shared by variants. No fallback runs between chat and terminal, and the record keeps `terminalOf`.

## Risks

This protects against mistakes, not forgery: an agent can write both files. dev3 cannot tell which question the user meant, only that they wrote the words after it was asked. Dictation that arrives as a paste does not count, and a paste the transcript does not mark with `<pasted_content>` counts as typed. Only the coordinator's own board is searched, and only Claude and Codex.

## Alternatives considered

Trusting the transcript alone would take a peer agent's text as the user's. The log alone would cut every long answer at its preview.
