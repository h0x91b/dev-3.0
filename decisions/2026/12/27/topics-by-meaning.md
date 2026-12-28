# The agent opens topics by meaning, and a list shows what its counter counts

Supersedes in part `decisions/2026/12/24/coordinator-topics.md`: who opens a topic, the copied reply, which cards stay on screen, and how a topic's questions are sent.

## Context

The user saw finished cards under For you while its counter said 0. A topic they had answered left and came back with the agent's confirmation. An "ok" in the chat became a card too.

## Investigation

- Both were rules, not races. An unread answer counted as For you even when it needed nothing, and a drawn card stayed until its list was picked again. The answer was read as it appeared, so the counter dropped to 0 under a card that stayed.
- In one coordinator chat, ten messages in 23 minutes opened ten topics. The agent merged eight of them by hand, and matters of three different tasks ended in one thread.

## Decision

- **For you and In progress hold exactly what they count.** A finished topic goes to the Archive at once; an unread answer is marked there. When the user is typing in a card that leaves, the panel follows it, with the words and the caret.
- **A chat message opens nothing.** The agent opens a topic only when its reply leaves something open: the user has to decide or do something, or the agent owes an answer later. One topic is one matter, not a message, a turn or a task. It closes when the matter is settled, even if the work goes on. Starting one with nothing left open is refused, so no topic is born finished.
- **The user's words enter a topic as an exact quote.** `run-start` and `steer` keep the user's messages under `said`; `manage_topic` files a fragment as `topic-heard`, and the host finds it in one of those messages. One message can serve several topics, each with its own words. A quote grants nothing: `settle_question` reads the source message.
- **One decision, one fragment.** Words that settled a question settle no other later. Several questions go in one call that names each, with three words or more. Words typed in a topic settle that topic's questions only; three words or more may also answer a task's question.
- **A topic can hold an action only the user can take**, such as a prompt in a terminal or a failed launch. Its reason, its place and what to do never fold. When it is linked to a Task Watch event, words and reading do not end it: dev3 closes the topic once that event is gone. Prompts live in memory, so their absence counts only in a process that has seen them. dev3's own dialogs, such as completing or starting a task, need no topic: they are on the user's screen already. A matter around one does, such as how to start a task or why it could not be completed. After a restart the topic stays open until the agent checks.
- **No watcher of its own.** dev3 looks when a prompt closes, a board is saved, a turn starts or the chat opens, and only at chats that hold such an action. An open prompt still does not wake a coordinator (`decisions/2026/12/21/task-watch-wake-event-driven-delivery.md`).
- **A late answer that needs nothing has its own signal**: a dot on the Topics tab and a line above the message field that opens it. For you does not count it. The user chose this from three pictures over a dot alone and over nothing.
- **A question answered elsewhere is withdrawn, not settled.** The user may answer in the task's own terminal, where dev3 cannot check the words. The agent withdraws its card with that reason, which grants nothing. `withdraw_question` arrives with the chat's first question (decisions/2026/12/28/tools-arrive-at-their-event.md), so this rule stands in its description.
- **Several questions on one card are answered together.** Each keeps its own pick, and one press sends all of them. The text field is one shared comment: it goes with the answer when a single question is open, else as a message of the topic, so no words are tied to a wrong question. The agent settles from it what it decides. A decision sheet and a picture question have no Send of their own there: the same press takes a finished sheet, and an unfinished one stays.
- **A long thread folds here and scrolls in the chat.** A Topics card shows everything from the third-last agent message or settled question on, with a button for what came before, never a scroll of its own: with twenty cards in one list, a scroll inside each would trap the wheel. The card beside a sentence is alone in focus, so it scrolls. Both draw the same thread. No single message is cut: a question often stands at its end, which was the part a cut hid.
- **Old ledgers fold as before.** `topics`, `topic-said` and `topic-next` are read and no longer written. An older dev3 ignores the new records: it shows such a topic without the quoted words.

## Risks

- The agent may forget to open a topic. That is why dev3 used to do it. A question asked with `ask_user` still always has one, and a run that starts with the user's message begins with the list of open topics. A message sent into a running turn brings none; there the result of `manage_topic` lists them.
- The host proves that the user wrote the words, not which question they meant. The settled card shows the quote.
- A sign-in, a folder trust question or a reviewer that never started inside a task has no signal in dev3. Such an action depends on the task owner's report.

## Alternatives considered

- **Fix the panel only:** a card per message stays, and merging them stays the agent's work.
- **A separate model that sorts messages:** it costs a call and time per message, and knows less than the agent.
- **Refuse every short "yes" while several questions are open:** the user rejected it. The agent reads the context, and asks when that is unclear.
- **A switch for the sort order:** the user rejected it. Priority goes first, then time.
- **Captions that explain a card:** the user rejected them. A card names the reason, the place and what to do.
