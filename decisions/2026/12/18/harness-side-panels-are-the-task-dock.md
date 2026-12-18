# A dev3 conversation's side panels are the task dock

## Context

Direction C of the harness conversation redesign ("Workbench") puts tabbed panels beside the conversation: a Session
overview first, then panels the user adds, hidden and shown with ⌘\. The task dock (`src/mainview/task-panels/`)
already hosts the artifact and agent-output panels in the same place, with tabs, a resize handle and a More menu.

## Decision

- **No new surface.** The side panels are the task dock with three additions. `TaskPanelDef.openable` opts a panel into
  the strip's `+` menu (`panelOpenable` in `registry.ts`; absent means no, so extension panels stay palette-only, as
  `harness-ui-plugin-slots` ruled). A Hide button and the `toggle-side-panels` shortcut (⌘\ on macOS, Ctrl+Shift+\
  elsewhere, because Ctrl+\ is the terminal's SIGQUIT) set one app-wide flag (`dev3-task-dock-hidden` in
  localStorage, `dock-store.ts`). While it is set, docked panels render offscreen (still mounted) and a Show pill
  replaces them; bringing a panel to the front clears it, opening one behind does not.
- **Session** (`session-panel.tsx`, `builtin:session`) opens behind on every dev3 task (`TaskWorkspacePane`), first and
  unclosable. It is read-only: what waits on the user (a row scrolls to and focuses the approval or question card),
  whether a turn runs, queued messages, and the branch's changed files (first 8, then a count). It loads only while it
  is the tab on screen.
- A dev3 task's dock follows the pane at 42 % (min 420 px) until the user sizes it. That width is kept under its own key
  (`dev3-conversation-dock-width`), written only by a drag or the keyboard: the artifact dock's key is written on every
  change, so nearly every install already has one and the 42 % would never apply.
- The copy says "Panels" / "side panels", never "Inspector": the UX bible already uses that word for the task info
  panel.

## Risks

- The hidden flag is global, like the file explorer's mode: hiding on one task hides every task's dock.
- ⌘\ is claimed on every task route, terminal tasks included, where it also hides the artifact panel.

## Alternatives considered

- A separate inspector column inside `HarnessConversationView`: a second side surface next to the dock, two resize
  handles, two tab hosts.
- Hidden per task: the user's intent ("give me the room") holds across tasks, and a per-task flag needs storage keyed by
  task that nothing ever cleans up.
