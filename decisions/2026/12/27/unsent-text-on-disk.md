# Unsent text is kept on disk

Supersedes the draft hold in `decisions/2026/12/21/restart-waits-for-dev3-agent-work.md` for text that is saved, and the
"lost by a quit" risk in `quit-asks-while-agents-work.md`.

The host no longer writes synchronously: `decisions/2026/12/29/limits-and-unsent-text-written-off-thread.md`. An answered save is still on disk.

## Context

A dev3 Agent message lived in the window: a map, and `sessionStorage` for added chats and the ⌃S stash. A quit, a crash or
an update lost it. The user decided it must survive.

## Decision

- **Where.** `~/.dev3.0/unsent-text/<task id>/<sha256 of the box's key>.json`, folder 0700, files 0600. A new path, so an
  older dev3 ignores it. Pictures and long pastes are separate `.blob` files named by their hash and written once. The New
  Task form uses the folder `new-task`. Nothing logs a value; RPC logs carry method names only.
- **Who writes.** The host (`src/bun/unsent-text.ts`), synchronously, temp file and rename: an answered save is on disk.
  The page (`src/mainview/unsent-text.ts`) sends a box 300 ms after the last key, at the latest every second, and at once
  on ⌘/Ctrl, a click, a lost focus or a hidden page, so ⌘Q does not race the pause.
- **Sent text.** The send itself names its box and an id. As the host takes the message it cuts the words from disk and
  keeps the id with a hash of the words, never the words. A save still on its way names the same id and is cut too.
  The send also names the revision its page last saw. What another window wrote after it is cut only when it is an exact
  copy of what was sent; anything more ("Firstly" after "First") is that window's own and stays whole.
  A page whose box took another window's text during a send does not save that box until the send is over, or dev3 would
  cut that save as the sent words typed on.
- **Moves between boxes** (draft and stash) write the new place first. A kill between the two leaves the text twice, never
  nowhere.
- **Two windows.** Every box has a revision; a save names the one it started from. A box nobody typed in follows the other
  window live. When both typed, the later keystroke wins the box, by idle time and not by clock, and the other text goes
  to the chat's stash. It is never overwritten silently. A send that leaves another window's text on disk is not
  pushed: the sender would take the revision without the text and write over it.
- **An edit of a sent message, a changed recalled prompt and a New Task form belong to one window.** They come back only
  when no living page (heartbeat) holds them. An edit whose message can no longer be edited goes to the stash.
- **Removal.** With the task when it completes, is cancelled or deleted; a start sweeps tasks another dev3 closed. A task
  that is not found keeps its text: a board that failed to load must not delete it.
- **Restart gate.** Pages now report only input that is *not* on disk: a save that failed or took over 3 s, a file still on
  its way into the box, an open edit of a pasted text. Only that holds a restart and shows the red line in the quit
  dialog. The gate, and the agreement to lose text, are unchanged for these cases.

## Risks

- The last 300 ms of typing are lost by a kill. A quit does not lose them.
- A kill in the milliseconds between dev3 storing a message and cutting it from the box shows it again in the box.
- Two dev3 processes on one HOME compare revisions on disk but get no push from each other, so a clean box can be stale
  until its next save, which then meets the other text as a conflict.
- Text is stored in the clear for as long as the task is open, as chat history is.

## Alternatives considered

- `localStorage`: per window origin and browser, no size for pictures, not cleaned with the task, a remote tab apart.
- Save only on quit: a crash or kill loses everything.
- One draft per window: nothing to merge, but text typed on the phone stays invisible on the desktop, and a sent message
  lives on in the other window.
- Removing the gate's draft hold altogether: a full disk would lose text without a word.
