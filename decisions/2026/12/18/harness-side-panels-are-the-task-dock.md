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
  localStorage, `dock-store.ts`). While it is set, docked panels render offscreen (still mounted) and a Show button
  replaces them: a pill floating over a conversation's empty margin, a thin rail of its own beside a terminal, never
  over terminal cells. ⌘\ is a no-op on a task that shows no dock (narrow, nothing open), so the flag never flips
  unseen. Focus moves only when the dock had it or its own button was used: to Show after a hide, to the active tab
  after a show, to the new tab after a `+` pick; from the composer it stays put.
- Bringing a panel to the front clears the flag, opening one behind does not. That includes the agent's
  `dev3 show-artifact` on the task in view: a fresh artifact asks to be seen, even though the user did not ask.
- **Session** (`session-panel.tsx`, `builtin:session-panel`) opens behind on every dev3 task (`TaskWorkspacePane`), first and
  unclosable. It is read-only: what waits on the user, whether a turn runs, queued messages, and the
  branch's changed files (first 8, then a count; the file name kept, the folder cut first). A waiting row scrolls to
  the approval or question card and focuses the card itself, never Run or an option: one stray Space after the click
  must not run a gated call. Its files are what the task header last read (`branchStatusCache`, any compare ref), so
  the two agree and nothing polls twice; with nothing read yet it asks once, the header's way
  (`branchStatusRequest.ts`). It loads only while it is the tab on screen.
- A dev3 task's dock follows the pane at 42 % (min 420 px) until the user sizes it. That width is kept under its own key
  (`dev3-conversation-dock-width`), written only by a drag that moved or by the keyboard; a double-click restores the
  42 %. The artifact dock's key is written on every change, so nearly every install already has one and the 42 % would
  never apply.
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
