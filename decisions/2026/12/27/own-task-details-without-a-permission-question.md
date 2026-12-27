# In Ask mode the agent describes its own task without a permission question

## Context

In "Ask" (`dev3-ask-changes`) every `bash` call waits for the user. dev3's own protocol makes an agent set the title,
the overview and the labels of its task at the start, all through the `dev3` CLI. So the first thing a newcomer saw was
three or more permission questions about dev3 itself, before one about their files.

## Decision

- One native tool, `describe_task`, sets the title, overview and labels of the conversation's own task. It is on the
  ungated list by its registrar, like the other dev3 tools.
- What may skip the question is only that: no status, priority, type or description, no other task, no new label. The
  call has no field for a task id; the host takes the task from the conversation and drops unknown fields.
- It keeps the rules of every agent edit: a title the user wrote stays, and labels are only added.
- It is offered only when the turn starts in Ask mode, and only to the conversation that speaks for its task. Elsewhere
  the CLI does the same without a question, and a second way would only cost context.
- The same steps through `bash` still ask. The tool's guidelines tell the agent so.

## Alternatives

- Letting known `dev3 …` command lines through: a shell line can hide a second command (`;`, `$()`, a changed `PATH`),
  and `task update` reaches every task and field. Parsing it is a guard to get wrong.
- Turning the checklist off in Ask mode: the board would show the raw first words of the request.
