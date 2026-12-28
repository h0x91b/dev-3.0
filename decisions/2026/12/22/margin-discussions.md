# Discussions beside a reply: a tool answers them, the ledger holds them

> Superseded in part on 2026-12-24 by `decisions/2026/12/24/coordinator-topics.md`: a coordinator's chat lists its threads in a side panel, a thread there needs no selected text, and the agent may close one.

## Context

A comment on part of a dev3 Agent reply went to the main conversation, so a side question and its answer pushed the work out of sight. The user chose the "discussion in the margin" prototype: the thread stands beside the text it is about.

## Investigation

- pi stores one linear conversation, so a thread has to be dev3's own record, tied to a stored message.
- An answer read out of the assistant's text could be forged by quoted text, and it would also stand in the main conversation.
- The Markdown is painted again while text streams, on a page change and after a restart. A node added to it would break React's tree, and a DOM path would not survive.

## Decision

- **Threads live in the run ledger** (`src/bun/harness/ledger.ts`) as appended `discussion-*` records. `discussionThreads` and `shownDiscussions` in `src/bun/harness/discussions.ts` derive every state. An older dev3 skips the records it does not know, and a chat without them has no threads.
- **The host makes every thread id.** A message id from the window makes a repeated send one message.
- **The user's message reaches the agent as a host notice**, the way an answer to `ask_user` does: into the running turn at its next step, or as a turn of its own. It waits behind a pending approval and never decides it. Each quoted line is prefixed and named as context, not an instruction.
- **Only `reply_in_discussion` answers** (`src/bun/harness/discussion-tool.ts`). The host accepts it for a thread of this conversation only. It ends the turn once the main conversation is owed nothing: the turn began with discussions alone, or its reply there is already written, and no message or thread waits. The model then has no message in which to repeat itself. pi ends a turn only when every call of a message asks for it, so each call names the threads the same message answers after it (`next`). Subagents do not get the tool.
- **A turn that only answered is not shown in the main conversation** (`discussionTranscript`). When it did more, that work shows under a line that names the thread.
- **The composer's Send joins a turn a card started** (`sendOrQueue`): the window may not know of that turn yet, and refusing the message there would show an error for a race the user cannot see.
- **No automatic resend.** A stopped, failed or silent turn leaves the message with "Ask again".
- **Resolve is the user's.** Since 2026-12-24 a thread can also be removed for good, which erases its ledger records: `decisions/2026/12/24/discussion-resolve-and-remove.md`. A late answer is stored in the resolved thread with a mark for new text; a follow-up opens the thread again. The agent is not told about Resolve.
- **The anchor** (`src/mainview/harness/discussion-anchor.ts`) is the message id, the quote, its place among equal quotes and the text around it, all compared without whitespace. Marks, leaders and cards are an overlay; the reply gets only inline spacing. When the words are not found, the card says so and points at nothing.
- **A reply can be discussed as soon as it is stored, not when its turn ends** (added 2026-12-24). pi names a message only after its own event, so the worker reads the id a microtask later and sends `message_stored`; the view keeps it on the live row (`HarnessLiveTurn.entryIds`). Before that the id came with the next full read, up to 12 messages or the whole turn later, and the menu hid the action. Reading the chat again after every message was rejected: it is the cost that read was spaced out to avoid. In a message still being written the item shows disabled with its reason.
- **Layout** (`discussion-layout.ts`): cards in the margin from `MARGIN_MIN_WIDTH`, otherwise under the block, as wide as the text column. Cards never overlap, and the one in use keeps its place beside its words; a card the user presses, resolves or reopens while those words are scrolled off the screen takes no place, so it cannot jump out of view. A margin card takes what the text leaves, 355 to 720 px, and never narrows the text for more (changed 2026-12-27). A card is capped at 80% of the transcript's height (at least 18rem), and only the message list shrinks to fit; the field is capped at 32%, at most 80% less the 15rem the rest of the card needs, and at least 4.5rem. The field is always there on a writable thread. A thread opens on its newest message; all earlier ones are in the same list, a scroll away. An open margin card counts into the stream's height (`minHeight`), so a chat resting on its end shows the whole card, a send brings the card's lower end into view, and so does the card's growth while the user writes in it, if its field was wholly on screen. A field the user scrolled away does not call them back.

## Risks

- Threads on a branch the user edited away go with it, because their text is no longer in the chat.
- An answer the model puts under the id of another open thread of the same chat shows there; the host can only refuse ids it did not hand to the agent.
- The words of a thread are not found by search in chat (⌘F), which lists messages of the main conversation.
- The model can still answer in the main conversation. The answer then shows there and the thread says it got none.
- Other dev3 windows learn of a thread from the ledger; what is open or folded is kept per window's browser storage.

## Alternatives considered

- **Thread in the stream under the reply:** pushes the conversation down, the problem this solves.
- **A side panel with all threads:** loses the link to the text and takes the place of Session.
- **A separate model call for each thread:** needs its own context and cannot do work the user asks for in the thread.
- **Parsing a tagged block out of the reply:** quoted text could forge an answer.
