# dev3 Agent hands digging to a subagent: a threshold in the rule, one hint on the meter line

> Partly superseded by `delegate-before-the-dig-in-large-chats.md`: the rule no longer counts searches, and the 20k threshold holds only in chats under 150k tokens.

## Context

The system prompt told dev3 Agent to use a subagent for work that "would flood your context", with no measure. An agent starts with one command and runs eight: a skills audit in a coordinator chat was part of a growth from 380k to 417k tokens. The same agent started scouts for work that needed a shell and had to start workers instead.

## Investigation

- Scout and Vision get `read`, `grep`, `find` and `ls` and nothing else (`READ_ONLY_TOOLS`). The tool said "read-only", which does not say that `git log` is out of reach.
- One tool result is cut at 50 KB, so 20k tokens are two or three full ones.
- The coordinator brief is shared with terminal agents, which have other tools, and it sits at its length cap.

## Decision

- **Rule**: the guideline of the `subagent` tool names the case (only the conclusion is needed, more than two or three searches or reads) and the exceptions (one command, or files the agent will edit). It replaces the old sentence.
- **Tool text**: a scout has no shell; commands, git and GitHub need a worker, told to change nothing when it only looks.
- **Hint**: one clause on the meter line once a turn's search and read results pass `DIGGING_THRESHOLD` (20k tokens, a guess) and no subagent was asked for in that turn (`src/bun/harness/delegation.ts`). It is read from the session's branch and stored in that call's stamp, like the working-update reminder, so a sent line never changes. A failed call took its line with it, so its retry says it again.
- **What counts**: `read`, `grep`, `find`, `ls`, and a `bash` command one of whose statements starts with a program that looks things up. A build or a test run does not count, piped into `tail` or not. Pictures do not count.
- **Coordinators**: `COORDINATOR_DIGGING_RULES` goes only into the system text of a dev3 Agent coordinator, after the priority rules and under the same condition: a brief the user wrote governs alone.

## Risks

- The threshold is untested on real chats. An agent that reads many files to edit them gets the hint too, once a turn; its words leave that case out.
- A script, an MCP tool and codemode are not recognized as searches, so their output is not counted.
- Tests prove that the text arrives, not that a model follows it.

## Alternatives considered

- **"Always use subagents"**: a child starts cold, costs its own tokens and is slower for a question one command answers.
- **A message to the agent**: stays in the chat and may cost a call.
- **The rule in the shared coordinator brief**: terminal coordinators would be promised a tool they do not have.
