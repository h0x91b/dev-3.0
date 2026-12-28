# Every new dev3 Agent task starts in Bypass permissions unless somebody chose a mode

## Context

`never ask` was already the default of a new dev3 Agent task. Two places differed: a folder added from the first screen started its coordinator and jobs in Ask (`Project.askBeforeChanges`), and Migrate to dev3 proposed Ask for a task that is not a coordinator. The user decided that for now nothing starts in Ask by default: the other modes do not work well enough yet.

## Decision

- `Project.askBeforeChanges` is gone, with everything that read it. The first screen says that the agent works in the folder without asking, and advises a copy, because dev3 keeps no older version there. An old projects file may still hold the field; it is ignored.
- Migrate proposes the same start as a new task.
- A mode somebody chose stays: Settings, the launch dialog, a stored preset, a running chat.
- **The gate for somebody else's code is untouched** (`2026/12/23/foreign-review-bypass-default.md`). A new review already started on the Settings preset, else Bypass, and still does. A chat on such code from before that mark stays in Ask, and an agent's suggestion never loosens what the task or Settings says.

## Risks

- In a folder without git a wrong change cannot be undone by dev3. The first screen says so before Start.

## Alternatives considered

- **Ignore the field but keep it:** two answers to one question in the code.
- **Ask for the first job only:** the mode would change between two jobs of one chat.
