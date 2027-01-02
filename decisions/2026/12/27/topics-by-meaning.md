# The agent opens topics by meaning, and a list shows what its counter counts

Superseded in part on 2027-01-01 by `decisions/2027/01/01/a-closed-task-ends-the-agents-word.md`: an agent's `next: agent` no longer keeps a topic in progress once its task is closed.

Superseded in part on 2026-12-31 by `decisions/2026/12/31/one-open-topic-takes-the-question.md`: a dismissed or withdrawn question decides no turn. While a question is open, an agent message that asks or only tells the user sets none, and a topic reopened only for the question is closed again unless it moved on meanwhile.

Supersedes in part `decisions/2026/12/24/coordinator-topics.md`: who opens a topic, the copied reply, which cards stay on screen, and how a topic's questions are sent.

## Context

The user saw finished cards under For you while its counter said 0. A topic they had answered left and came back with the agent's confirmation. An "ok" in the chat became a card too.

## Investigation

- Both were rules, not races. An unread answer counted as For you even when it needed nothing, and a drawn card stayed until its list was picked again. The answer was read as it appeared, so the counter dropped to 0 under a card that stayed.
- In one coordinator chat, ten messages in 23 minutes opened ten topics. The agent merged eight of them by hand, and matters of three different tasks ended in one thread.

## Decision

- **For you and In progress hold exactly what they count.** A finished topic goes to the Archive at once; an unread answer is marked there. When the user is typing in a card that leaves, the panel follows it, with the words and the caret.
- **The Archive tab inside the panel has no dot since 2026-12-31**: the user found it noise. Unread topics stay marked in the list, and the dot on the Topics tab stays.
- **A chat message opens nothing by itself.** A topic is one matter that needs the user's attention, not a message, a turn or a task: a decision or an action of theirs, a problem, an answer owed later, a result they waited for. It closes when the matter is settled, even if the work goes on. A new one may be born finished, with text, when it is a complete answer they asked for.
- **A run's final reply says where it belongs, and dev3 files it.** The user may read only Topics, and a result that arrived in a run woken by a subagent went to the chat alone. The reply ends with a hidden `dev3-matter:` line, on a line of its own (only one that ends the reply counts, and none in a fence the length limit cut open): a topic, a new one, or a note that stays in the chat. It is written once, and `reply-filing.ts` files it as soon as pi has stored it, before a steer is taken in, so nothing newer lands ahead of it. A reply with no usable line gets a topic of dev3's own, for the user. A needless topic is better than a lost reply, and there is no catch-all topic.
- **Before that, dev3 asks for the line beside the conversation** (`side-question.ts`): one request with what the chat's last request sent, the reply and the question, on the same model and account. Nothing of it enters the session and only its cost is stored; 60 seconds at most, and no retry beyond renewing a rejected sign-in. It starts or continues no provider thread, goes over SSE so the live WebSocket stays, takes no output limit of its own (a thinking budget must fit), and no meter or extension hook sees it. A message of the user ends it at once, and the reply then gets that topic of dev3's own. A hidden step in the session, tried first, leaked into the stream, the history, search, later context and erasure, and raced a steer.
- **After a crash** the replies of a run with none filed are read back from the session, at boot or before a send, once lost steers are back in the queue. One whose topic holds something newer of that run, or was closed or reopened since, is posted `late`: it moves the topic nowhere. A record that cannot be written leaves the run without its mark, for this same path. A topic dev3 starts has an id made from the run and the message, so two processes start one. A reply answered as a note leaves a `reply-filed` record with its message id, so it is not asked about or filed again.
- **`status` is a bare "done" or "started" in a topic.** It is stored as `next: "none"` with `quiet`, so an older dev3 reads it, and it does not count as unread.
- **Every run is told the topics**, except a compaction: those waiting for the agent first, with the user's last words there. A run that takes no message of theirs does not repeat a list the model still reads.
- **The user's words enter a topic as an exact quote.** `run-start` and `steer` keep the user's messages under `said`; `manage_topic` files a fragment as `topic-heard`, and the host finds it in one of those messages. One message can serve several topics, each with its own words. A quote grants nothing: `settle_question` reads the source message.
- **One decision, one fragment.** Words that settled a question settle no other later. Several questions go in one call that names each, with three words or more. Words typed in a topic settle that topic's questions only; three words or more may also answer a task's question.
- **A topic can hold an action only the user can take**, such as a prompt in a terminal or a failed launch. Its reason, its place and what to do never fold. When it is linked to a Task Watch event, words and reading do not end it: dev3 closes the topic once that event is gone. Prompts live in memory, so their absence counts only in a process that has seen them. dev3's own dialogs, such as completing or starting a task, need no topic: they are on the user's screen already. A matter around one does, such as how to start a task or why it could not be completed. After a restart the topic stays open until the agent checks.
- **No watcher of its own.** dev3 looks when a prompt closes, a board is saved, a turn starts or the chat opens, and only at chats that hold such an action. An open prompt still does not wake a coordinator (`decisions/2026/12/21/task-watch-wake-event-driven-delivery.md`).
- **Superseded on 2026-12-29** by `decisions/2026/12/29/while-you-were-away.md`: the line above the message field is an entry of "While you were away" now, and the dot stays.
- **A late answer that needs nothing has its own signal**: a dot on the Topics tab and a line above the message field that opens it. For you does not count it. The user chose this from three pictures over a dot alone and over nothing.
- **A question answered elsewhere is withdrawn, not settled.** The user may answer in the task's own terminal, where dev3 cannot check the words. The agent withdraws its card with that reason, which grants nothing. `withdraw_question` arrives with the chat's first question (decisions/2026/12/28/tools-arrive-at-their-event.md), so this rule stands in its description.
- **Several questions on one card are answered together.** Each keeps its own pick, and one press sends all of them. The text field is one shared comment: it goes with the answer when a single question is open, else as a message of the topic, so no words are tied to a wrong question. The agent settles from it what it decides. A decision sheet and a picture question have no Send of their own there: the same press takes a finished sheet, and an unfinished one stays.
- **A long thread folds here and scrolls in the chat.** A Topics card shows everything from the third-last agent message or settled question on, with a button for what came before, never a scroll of its own: with twenty cards in one list, a scroll inside each would trap the wheel. The card beside a sentence is alone in focus, so it scrolls. Both draw the same thread. No single message is cut: a question often stands at its end, which was the part a cut hid.
- **Old ledgers fold as before.** `topics`, `topic-said` and `topic-next` are read and no longer written. An older dev3 ignores the new records and fields: it shows such a topic without the quoted words, and a filed reply as any message of the agent's. Only runs marked `matters` are filed, so no earlier reply is filed on upgrade. An edit of a message, or a removed discussion, takes a filed copy along with the reply it was copied from; a topic that holds anything else stays, without a title dev3 took from that reply.

## Risks

- The agent may call a result a note. A question asked with `ask_user` still always has a topic. A message sent into a running turn brings no list; there the result of `manage_topic` lists them.
- The request for a line leaves tools declared, to keep the prompt cache, and discards an answer that calls one. A request cut short or timed out is missing from the cost.
- The host proves that the user wrote the words, not which question they meant. The settled card shows the quote.
- A sign-in, a folder trust question or a reviewer that never started inside a task has no signal in dev3. Such an action depends on the task owner's report.

## Alternatives considered

- **Fix the panel only:** a card per message stays, and merging them stays the agent's work.
- **A separate model that sorts messages:** it costs a call and time per message, and knows less than the agent.
- **A "No topic" topic for replies with no line:** rejected by the user.
- **Refuse every short "yes" while several questions are open:** the user rejected it. The agent reads the context, and asks when that is unclear.
- **A switch for the sort order:** the user rejected it. Priority goes first, then time.
- **Captions that explain a card:** the user rejected them. A card names the reason, the place and what to do.
