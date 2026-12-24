# Composer focus on entering a dev3 chat

## Context
Opening a dev3 Agent task left focus on `<body>` (board click) or on the sidebar row that opened it, so the first keystrokes went nowhere. The only autofocus was a layout effect in `HarnessConversationView` that ran for chat tabs only, needed focus on `<body>`, and fired again on every `loading → ready`, so a conversation reload could take focus back from a reader.

## Investigation
The task terminal focuses on its first fit after mount (`TerminalView`), but a chat's view also mounts without the user: a wake, a status change that brings the chat tabs back, a task update that adds a launched chat. Mounting alone cannot tell an entry from background activity. Focus at mount is either `<body>` (the board unmounted), the row or tab that was clicked, or whatever the user moved on to.

## Decision
`src/mainview/harness/composer-entry-focus.ts` (`useComposerEntryFocus`, called once by `TaskConversation`). A mount counts as an entry when it lands within 1.5 s of a trusted `pointerdown` or `keydown` that did not land inside the same task's workspace (a module-level capture listener records the last one and the `data-task-workspace` it hit; that task's chat tab strip still counts as opening), or when `requestComposerEntry(conversationKey)` asked for it — `SpawnAgentModal` does, because a launched chat appears only after the host's task update. The entry waits up to 15 s for the conversation and an enabled box, then focuses once with `preventScroll`, only if focus is still on `<body>` or on the unchanged element that opened the chat, and that element is not a text field, a `role=tab` (arrow keys keep the tab strip) or a terminal. Any pointer press or focus move before then, an open modal or menu, a text selection elsewhere, a decision in the dock, or a touch-first device drops the entry. A draft read back into a fresh box gets its caret at the end; an existing selection is kept. A conversation that stayed mounted behind a dev3 task's terminal counts as entered when it is shown again, under the same rules.

## Risks
A click inside a task's own chat (its text, composer or dock) never opens that task's chat, so a background remount right after it does not take focus; a background mount within 1.5 s of a click elsewhere, with focus on `<body>`, still would. A conversation that needs more than 15 s to load is not focused. Entries without a DOM gesture, such as a click on a native OS notification or a page reload that restores the task, do not focus.

## Alternatives considered
Focusing on every mount, as the terminal does, steals focus on wake and status changes. An explicit request from every caller that opens a chat (board, sidebar, switcher, tabs, notifications) touches many files that other work is changing, and misses the ones nobody remembers. Focusing on `ready` with `document.activeElement === body` only (the old rule) refocuses on every reload and ignores the sidebar entry. Typing on `<body>` redirected into the composer, like the terminal's printable-key catch, was left out to keep this change to entry focus.
