# Review comments are on disk while they are typed

Extends `decisions/2026/12/27/unsent-text-on-disk.md`.

## Context

A kill -9 lost every review comment not yet added, with its markers: the composer held its words in component state. The person's own words are the one thing dev3 must never lose.

## Decision

`src/mainview/review/review-drafts.ts` keeps one draft per surface (`diff:<file>`, `md:<file>`, `file:<path>`, `media:<id>`, `compare:<a>:<b>`, `artifact:<id>:<version>`, `edit:` and `reply:<comment>`) in the store the chat's unsent text already uses. A draft holds the place and the words, so the box reopens where it was. An artifact's half-filled form uses the same store.

- **One draft per file in the diff.** A click on another line moves the words there instead of dropping them.
- **The words follow their line.** The draft keeps the text of its last line; when an agent moved it, the box opens at the nearest line that says the same. When no line does, the old number stays: words are never dropped.
- **Every field is keyed by its draft's own name.** The diff viewer lives on across tasks, and a field keyed by line alone carried one task's words into the same file of another.
- **A picture's draft now waits for its picture.** Going to the next one used to drop it.
- **The draft goes only once the task record took the comment.** A refused comment comes back into the box.
- Cancel, Escape and closing the comment panel still drop it: that is the person's own decision.

## Risks

- A crash between storing the comment and dropping its draft leaves it in both. That is the cheaper mistake.
- The camera of a 3D model is not kept; its markers sit on the model itself.

## Alternatives considered

- **A draft per line:** several half-written comments in one file could not all be open again, so some would sit hidden.
