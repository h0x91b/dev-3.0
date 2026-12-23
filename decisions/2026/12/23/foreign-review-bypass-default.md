# New dev3 Agent reviews of someone else's code start in Bypass

## Context

`decisions/2026/12/21/chat-permissions.md` made foreign code always run in Ask. The host masked a stored `never-ask`, the
launch dialogs disabled Bypass, and the chat's permissions control was locked. A person reviewing an external pull request
could not choose otherwise. dev3 Agent has no equivalent of Claude's Auto mode yet, so Ask on a review means a card for
nearly every command.

## Decision

- **A new launch on foreign code starts in Bypass** when nobody chose a mode. This lasts until dev3 Agent has an Auto mode.
- **Order:** the mode picked for this launch, then the mode stored on the waiting task, then the dev3 preset in Settings,
  then Bypass (`savedDev3Config`, `storedDev3Config`). An Ask in Settings is always a person's pick, because dev3 itself
  only ever saves `never-ask` there. Ordinary tasks keep their old defaults.
- **Bypass on foreign code needs a mark, `foreignBypass`,** on the task or the added chat. Without it `effectiveDev3Mode`
  answers Ask whatever `configId` says. Only the host writes it: when a launch starts (`stampForeignBypass`,
  `addHarnessChat`) and when the person switches the chat's permissions (`setHarnessMode`, a renderer-only RPC).
- **Old chats stay in Ask.** They may hold a hidden `never-ask` that was only masked. They carry no mark, so an update, a
  resume, a restart or a model change does not turn it on. A dialog that reopens one starts on the mode it really ran in.
- **An agent cannot loosen it.** `--config dev3-never-ask` for a task on foreign code is held to the task's or Settings'
  mode (`heldToForeignMode`), with or without the approval dialog. No socket method, task field or launch variant sets the mark.
- **Own code that turns out to be foreign drops the mark**, on the task and on every chat (`applyTaskUpdate`). A turn already
  running keeps its gate, and the composer shows that gate until the turn ends.

## Risks

- In Bypass, a prompt injection in the reviewed code can run commands as the user. That is the accepted trade-off. The
  other foreign-code rules do not read the mode: branch config, scripts, skills, instructions, MCP, extensions, agent trust
  and account isolation stay as they were, and so do dev3's own confirmations.
- A task waiting in To Do from before this change may hold an Ask that the old dialog forced. It cannot be told apart from a
  picked one, so it stays Ask. The launch dialog shows it.
- An older dev3 on the same data ignores the mark and enforces Ask. No migration is needed.

## Alternatives considered

- *Trust `configId` alone.* It would silently turn on Bypass in every old review with a hidden `never-ask`.
- *A new mode value.* An older dev3 could not parse it and would lose the model stored in the same string.
- *A launch-variant field from the dialog.* An agent's request carries variants too, so it could be forged.
- *A second confirmation.* The mode is visible and can be changed in the launch dialog and the chat.
