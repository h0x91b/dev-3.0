# dev3 sends an agent what changed, not the whole text again

## Context
An audit of dev3 Agent chats for 25-26 December found that the largest token cost was dev3's own repeated text. pi sends a changed section of the system prompt whole, so 2,600 changed characters of the protocol brought 47,000.

## Investigation
- The sections re-sent in 35 hours, by size: `addendum` (protocol and the user's rules), `skills`, `project_context`, `rules`, `dev3_notes`. Splitting the protocol alone would leave half of it.
- pi compares the new prompt with the sections stored in the session. The request can differ from the session, as `system-cut.ts` already uses.
- pi writes sections of dev3's own after the project's files. The user's rules must stay ahead of them, so moving text into new sections changes precedence, and renaming sections would make every living chat send all of it once more.
- 100 of 126 question notes repeated an open question the context already listed. Half of a watch digest was its fixed opening and closing words.

## Decision
- **Changed parts on the wire** (`src/bun/harness/system-changes.ts`). The session keeps whole sections. In the request, a later version is told as its new, changed and removed parts: a file, a heading, a listed skill, a line of pi's own lists. A removed part is named with the words that it no longer applies.
  - A part is worked out only from what stands before it in the request, so equal branches give equal bytes and the cached prefix holds through later turns and a restart.
  - It goes as free text, not as a section: a provider route that merges the prompt then still has the last whole section.
  - The whole section goes when parts cannot be told apart by name, when more than 70% changed, for short sections, and for the user profile, which must be removable without a trace.
  - Models that take one prompt are unchanged: pi gives them the current text, once.
- **An older build's calls stay as sent.** A call's stamp says `changes`; system text before the newest stamp without it keeps its bytes, so an update of dev3 does not break a warm cache.
- **Old copies leave earlier.** Beside an edit, a model switch and the 10% share, they now go when the last reply is older than the provider can keep a cache: 1 hour on Anthropic, 24 hours elsewhere. Any earlier cut would cost a full read.
- **Notes on the task** no longer carry their place or a total, so one new note changes one part.
- **Question note**: sent when a question is not in a note the context still shows, or one was dismissed. A compaction or an edit that takes the note out brings it back.
- **Queue receipt**: in full once per agent and run of dev3, then one line that still says not to send again.
- **Watch digests** say how to read them while no earlier digest in the context does. Unchanged obligations return only when they left the context; a terminal coordinator, whose context dev3 cannot see, keeps the 6-hour repeat. A memo write answers with the task's state, not the memo.
- **A whole board** lists the 5 newest finished tasks and a count. A finished task that is news is always listed.
- **Reply reminders** of a completed or cancelled recipient are dropped, at the deadline and again when a held one is about to be typed.

## Risks
- A model has to apply a change to text far above it. The words say what to read in place of what, and a compaction or a cut states the whole section again.
- A reordered section with no other change goes whole; one that also changed loses the new order until the next cut.
- A coordinator hears of a recipient that finished without a reply from the board and the digest only.

## Alternatives considered
- **A section per heading**: no code in the request path, but 25 more section names, a changed order against the project's files, and nothing for `skills`, `rules` and `project_context`.
- **Cutting the old copy at every change**: loses the whole cache each time.
- **Dropping the receipt's full text**: the sender would never learn that its message does not answer the recipient's question.
