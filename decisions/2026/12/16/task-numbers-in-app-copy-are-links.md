# Task numbers in app copy are links

## Context
Agent-ask dialogs, the completion strip, card chips and dependency notes print other tasks as `#N` ("Task #1 asks to complete task #43"). Only agent-written `<seq:N>` tokens were links (`TaskRefText`); every number the app printed itself was dead text, so reaching the task meant searching for it by hand.

## Decision
`TaskSeqLink` (`src/mainview/components/TaskSeqLink.tsx`) renders such a number as the same chip a `<seq:N>` gets and opens it through `openTaskBySeq` (`task-ref-open.ts`): the backend resolves the seq on its board, a known task id wins over the variant group's first member. Copy stays one translated string: callers interpolate `taskLinkSlot(name, label)` and render with `renderTaskLinks`, which folds the copy's own `#` into the link; `ConfirmOptions.taskLinks` carries the links for `confirm()`. Following a link never answers an ask: a completion offer with a bar parks (`moveOffersToTask`) and then navigates, exactly as the subject card's title does since #2605; dialogs with no bar (cancel, reset, launch, a To Do target) stay open and the task opens behind them. A task's title opens it the same way: the subject card's title follows its `#seq` (behind the dialog when the dialog has no open of its own), and copy that names another task by title next to its number interpolates `taskTitleSlot(name, title)`, which renders as an underlined text link bound to the same slot spec.

## Risks
A slot is a private-use-character marker inside a plain string. Anything that reads `title`/`message` as text outside `ConfirmDialog` must pass it through `plainTaskLinks`, or it shows the marker. A surface's own `#seq` (header, card, sidebar row) is deliberately not a link: those already are the task.

## Alternatives considered
Matching `#N` back out of the rendered string: fragile, since titles interpolated into the same copy can contain `#12`. Splitting every string into before/after keys: triples the i18n surface and breaks word order in ru/es. Making title/message `ReactNode`: every caller and test that reads them as text would change, for no gain over slots.
