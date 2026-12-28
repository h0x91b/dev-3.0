# Some rules reach a dev3 Agent when they matter

## Context

Every dev3 Agent chat started with the full rules for pull requests, merging and completing a task, though most chats reach none of them for a long time. Moving text into files the agent should open fails: when the UI-blocks catalogue was loaded on demand, 8 of 15 chats never read it.

## Decision

- **dev3 delivers, the agent never has to remember.** `rules-on-time.ts` reads the agent's own calls (`shell-commands.ts` finds the commands a bash text really runs) and adds the rules to the conversation.
- **A rule that forbids an action comes before it.** The first merge, auto-merge or completion request of a chat does not run: its result is the rules and "make the same call again". Rules that only shape an action come with its result.
- **Commands for another task are held once too** (create, start, change, close): their rules say which flag makes a review task or what a start costs, which is no use afterwards. Any one of them is enough, not one per task. A coordinator has these rules from the start instead: its work is other tasks.
- **First use of a message, a note, an artifact, a ping or a vent** brings that command's details with its result. How to write each one stands in the start text.
- **A long first turn is reminded once** when the branch, title or overview is still missing after ten results (`start-checklist.ts`). It comes with a result, never after the answer, which would put an extra reply under what the user reads.
- **The scratch greeting is gone:** a dev3 Agent scratch chat sends nothing by itself, so the user's first message always comes first.
- **One sentence of each stays in the start text**, so an agent decides rightly before it tries.
- **What was said is read from the chat's own results.** No separate state: a restart, a cleanup or a compaction cannot make dev3 forget. After a cleanup took the text, a pull request the agent already read the rules for merges at once and gets them again with the result; another one is held.
- **Two merges in one message are both held:** the second was written before the rules were read.
- **A command is found by its position, not by its text.** In ten days of real chats (268) a match on the text alone met a mere mention first in 47 of 154 chats that opened a PR and 10 of 130 that merged; a match on the first word missed 289 of 313 merges. A shell function around `gh` counts as `gh`.
- **Each `dev3 pr create --auto-merge` is a merge of its own**, told apart by its title: more than half of all merge calls have this form.
- **With approvals on, the held call asks nobody.** The user would approve something that then does not run. The rerun asks as usual.
- Subagents get nothing: they have no protocol, and their parent holds the user's word.

## Risks

- A merge hidden in a script file, or in a language other than shell, is not recognised (13 runs in 3 of those chats, each after a direct merge). The sentence in the start text still forbids it, and GitHub's branch protection still applies.
- The hold costs one extra step per chat that merges or completes.

## Alternatives considered

- **Rules in the result only:** too late for a merge.
- **A skill or a file to read first:** depends on the agent's memory.
- **A custom entry in the session per delivery:** a second truth beside the results that hold the text.
