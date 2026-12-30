# "Decided for you" is a list of its own, and both lists stay in reach

Supersedes in part `decisions/2026/12/29/while-you-were-away.md`: "One list", the tab, and what the user finds once it is closed.

## Context

On the first morning with one list for both, the user found one line of news under eleven decisions, each with its full question and answer. He asked for two places and less text. When he had closed the list, its tab was gone and he could not look again.

## Investigation

- Four coordinator chats recorded 70 decisions in two days, up to 15 in one chat in a day. None was undone.
- Entries of two days ago were still new because only opening the list, or watching an entry arrive, marks it seen. The user had written in the chat many times since. That worked as designed.

## Decision

- **Two lists.** "While you were away" holds the agent's news and late answers in topics. "Decided for you" holds decisions. Opening one marks nothing of the other.
- **Two buttons at the end of the question row, always there** in a coordinator's chat, also when read or empty. Read, they are pale and carry no number. They are buttons and not tabs, since what they open is never a question; closing one brings back the question that was in front.
- **Names show while they fit, else icons.** They fit when the row holds them beside the tabs with their text in full (`src/mainview/harness/names-fit.ts`). Every width is taken as it would be unfolded, so the answer does not depend on the state and cannot flicker. It is asked before paint.
- **One element for the row, with and without questions.** The buttons stay at its end and keep the focus when a question arrives.
- **A decision is one line of at most 80 characters, which the agent writes** (`line` of `report_decision`, `lines` of `answer_task_question`). The question, the options, the reason and "Ask to undo" open on a click. An older record has no line: its choice and question stand on one line, cut at the end.
- **Every decision is listed and counted, and none goes away by age.** The user chose this over hiding routine ones.
- **Seen entries come back ten at a time** under "Show earlier". This also reaches them on a phone, which has no Session tab.

## Risks

- A busy coordinator still gives ten or more lines a day. If that is too much, the bar for recording is the place to look at.
- An older dev3 on the same chat ignores `line` and shows the question.

## Alternatives considered

- **A row of their own above the message field:** names always in sight, for 36 px all the time. **"Decided for you" in the message box:** furthest from the news. The user saw both in pictures and chose the row's end.
- **A mark for what is worth undoing, the rest in the history alone:** by one reading 17 of the 70. Rejected by the user, who wants to see all.
- **Writing in the chat, or a day going by, marks as seen:** it does not prove that they saw it.
