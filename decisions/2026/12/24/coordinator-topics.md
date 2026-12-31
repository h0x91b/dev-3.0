# Topics in a coordinator's chat: dev3 opens them, the ledger holds them

Superseded in part on 2026-12-27 by `decisions/2026/12/27/topics-by-meaning.md`: a chat message opens no topic, the reply is not copied, a card stays only while its list counts it, one press sends every kind of question, and a question without a thread takes words alone.

Superseded in part on 2026-12-31 by `decisions/2026/12/31/one-open-topic-takes-the-question.md`: a question that names no topic joins its task's one open topic, also a question passed on for a task; with several it is refused with their list, since a guess would mix matters; with none, or for a question passed on about another task or board, a new one opens, and `topicId: "new"` starts one unless the same words already wait for an answer. A topic with another task's or board's question never matches.

## Context

A coordinator talks to its user and to many agents in one chat. The user asked something, went to another task, and ten agent messages later the answer was out of sight. A question such as "Allow X to open a PR?" also came without what X had done. The user wanted what waits for them, and their own conversations, in one place, with replies inside each thread.

## Investigation

- Margin discussions already are ledger threads with their own delivery and `reply_in_discussion`. They lacked a start without selected text, a name and a list.
- In this project, 7 of 48 coordinator answers were followed by ten or more agent messages before the user wrote again, 104 at most.
- A model that has to file each conversation itself forgets some of them, and those are the ones that get lost.

## Decision

- **Topics are a choice, off by default.** `coordinatorQuestions` says where a coordinator's questions show: `chat` (cards above the message field, no topics, the chat works as any other), `topics` (the Topics tab, no cards) or `both`. A turn keeps the rule it started with, through a planned restart and after a crash it goes on from too. Turning it off writes nothing: the chat gets its margin threads only, and the topics come back with the setting. A message already on its way still reaches the agent, which answers one from a topic in the chat too.
- **A topic is a discussion without an anchor** (`src/bun/harness/discussions.ts`). Only a coordinator's primary chat has them, by the same rule as `task_watch` plus that setting (`topicsAllowed`); its margin discussions are listed with them. Turns and the Archive follow that rule too, not whether a topic exists. A thread on a reply is always sent to the chat, however old.
- **dev3 opens a topic for every message the user sends in that chat, and copies the reply into it.** The topic of a message is written inside the `run-start` or `steer` record that takes it, so a run that never reached the model leaves none. The reply is the first one the agent ends a step with after it took the message. The model only names, merges and closes topics (`manage_topic`).
- **Every question belongs to a topic.** There `ask_user` requires `context` (what the task is about, what was done, why a decision is needed) and `task`, the number its card opens, or 0 for none. A topic keeps one task: a question about another one starts its own. The same words about another task, or in another named topic, are a new question, not a repeat. It takes a consequence per option and one advised option.
- **Words without a picked option never answer a question that has options.** They go into the thread and the question stays open; a question an older dev3 asked has no thread and waits for a pick. A decision sheet and a picture question keep their own field and Send, and what is written there is an answer; so is what is written on the card above the composer.
- **The agent may settle a question from the user's words** (`settle_question`), only with a literal quote. The host accepts it when the user wrote those words in this chat or in a topic after the question was asked, and records which message held them: that message alone is answered by the record. Only their own words count: in a review they send, the quotes, excerpts, GitHub comments and others' replies never do, only the newest part of a review thread is new, and a text dev3 composed behind a button is none of theirs (`composed`). One or two words count only as a whole message or inside the question's own topic, so an "ok" about something else decides nothing. A message of several pieces (review parts, or pastes sent without typed text) is searched piece by piece, so no quote runs from one into the next and none of them is the whole message. A paste beside typed words is not searched, and those words are not the whole message then. The answered question says "Recorded by the agent from your message" and links to the topic or margin discussion that holds the words. A permission prompt is never settled this way.
- **The panel is split by whose turn it is, not by kind** (`turnOf`). For you: the agent asked, answered or ended its turn without an answer, the run that took a decision failed or was stopped, or a question was asked after the user's last words there. In progress: the user wrote or decided, and the agent owes the next word, until the run that took the decision, its retries and waits included, is over. Archive: nobody owes anything. The host also says since when each topic is on its side. The user tried a split into questions and discussions and could not see what needed him: a topic he had answered stayed where it was.
- **The agent says with each message whose turn is next** (`next`: user, agent, none), so a confirmation disturbs nobody. A copied chat reply counts as none: it shows once as new and goes to the Archive when read. A `next` given without a text waits for the topic's next copied reply, whichever run writes it, until the user writes there again.
- **The agent may close a topic.** An answer the user has not read keeps it in sight.
- **What the user has seen is kept on the host**, per thread (`discussion-read`, the time of the newest message seen), so every window and device agrees. It carries no text, wakes nobody and moves no turn. A merge never turns unread news into read: with any unread, the mark stays just before the oldest of it. A window that has not seen a merge marks nothing.
- **Finished topics are read in pages.** A coordinator lives for months, so the live list carries the topics somebody owes something in and the newest 50 finished ones, and the Archive reads the rest from the ledger, 50 at a time (`readFinishedHarnessTopics`). Nothing leaves the ledger.
- **Each list is a queue: a topic joins at the end when the turn comes to that side.** Nothing moves while the user looks. Only their own act takes a card away; one the agent took over stays in its place until the list is entered again, and what arrives is added at the end.
- **With `both`, a question shows in Topics and on its card above the composer**: both places draw one question record, so an answer in either closes both. With `topics` there are no cards, and one line above the composer counts the questions while the panel is not on screen. Permissions, payment and subagent setup always stay in the dock.

## Risks

- A message sent into a running turn has no topic until the agent took it. Only the dev3 that runs the turn knows when; another one, or the same after a crash, shows the topic once the run is settled. Otherwise a reply written there would be lost when the message is recalled.
- A step's reply can be about something else than the user's message it follows. The topic then holds the wrong words; the chat still has the right ones.
- The quote check proves the user wrote the words, not that they meant that question. The answered question shows the quote.
- Many short messages make many topics. The agent is told to merge or close them; the finished ones are in the Archive.
- An agent that says `user` for every message brings the noise back; its tool text forbids it for reports and politeness.
- An older dev3 ignores topics and shows the questions in its dock.

## Alternatives considered

- **Hiding agents' messages in the chat:** conversations still mix, and an answer still scrolls away.
- **A pinned summary the coordinator writes:** cannot be answered in, and goes stale when it forgets.
- **A full-width messenger view in place of the chat:** built as a mock-up and rejected by the user: a second chat to learn.
- **An inbox across projects:** designed earlier and set aside; its card and its wording rules are used here.
