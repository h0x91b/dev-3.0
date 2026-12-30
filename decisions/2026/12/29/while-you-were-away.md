# "While you were away": one list of the few things the user must know

Supersedes in part `decisions/2026/12/27/human-attention-is-the-scarcest-resource.md` ("Built: Decided for you": where the list stands and what clears it) and `decisions/2026/12/27/topics-by-meaning.md` (the line for a late answer above the message field).

> Superseded in part by `decisions/2026/12/30/decided-for-you-apart.md`: decisions have a list of their own, and both are lasting buttons instead of a tab that goes away.

## Context

The user came back after an hour in which a coordinator had handled some 30 tasks. Four of them mattered to him, and he could find them only by scrolling. Questions were in sight, and so were the coordinator's own decisions. Bad news, a claim taken back and a changed plan were not.

## Investigation

- "Since you left" keeps its mark in each browser's `localStorage`, so a phone and a desktop know nothing of each other. The host has one value for "window in front" and one for "open task" (`src/bun/rpc-handlers/shared.ts`): the last device to report wins.
- A phone has no Topics tab, and the line for a late answer showed only beside one. There a late answer had no sign at all.
- No task records when its pull request merged, only that it did.

## Decision

- **The agent marks the news itself, with `report_news`** (`src/bun/harness/news-tool.ts`): one sentence of at most 160 characters and one of four kinds. Bad news, something it said that was wrong, a changed plan, something the user will notice. A second small tool, not a wider `report_decision`: that one needs a question, its options and the kinds the autonomy switches check, and optional fields would weaken the check.
- **At most five of its entries wait at once.** A sixth is refused with the list of the five, and has to replace one. The replaced one is not lost: it stands under Earlier. Decisions and late answers do not count.
- **One list** (`src/bun/harness/away.ts`): that news, the coordinator's own decisions, and answers in finished topics nobody has read. News that names a topic covers the answers that topic had by then, so nothing stands twice. A later answer stands on its own. Questions are never in it.
- **It is the last tab of the question bar**, where "Decided for you" was, chosen by the user from three forms in pictures. It opens by kind, bad news first. With no question open it is a chip with the newest sentence beside it. Beside more than two questions, or in a narrow pane, it is the icon and the number, with the full name in the tooltip and for a screen reader.
- **Topics that wait for the user are a yellow chip in the same bar**, no line of their own.
- **Opening the list marks its entries seen**, exactly those it shows. They stay on screen as new until the user closes it. Coming back to the window does not close it.
- **Seen is kept by entry in the chat's ledger** (`away-seen`), so every device agrees and nothing that came meanwhile is marked with the rest.
- **An entry that comes in front of the user is seen at once.** The window that shows the chat says so: it is visible, it has the focus, and somebody pressed a key, scrolled or moved the pointer in the last two minutes (`src/mainview/harness/present.ts`). An open list takes such an entry in. In doubt an entry stays unseen: a needless line costs less than a lost one.
- **The grey line counts since the user last wrote or answered in this chat**, not since they left. That moment is in the ledger and the same on every device; "away" would be a guess. It counts the coordinator's own tasks that were completed since, and the merged pull requests of those tasks.
- **Only a coordinator's primary Bobr chat has it.** There the Session tab's "Since you left" gives way to the list's history. Other chats keep "Since you left".
- **Old ledgers read as before.** `decisions-seen` is read and no longer written. An older dev3 on the same chat ignores the new records and shows decisions as unseen again.

## Trial of the wording

One model got only the tool's text and 30 made-up events of an hour. It marked nine, all of a fitting kind, and none of the merges, green runs, questions or own decisions among them. The limit then left five: it dropped both "you will notice" lines and put related ones together. It left out one the maintainer might want, a freeze found in review before anybody met it. One model, one try, no live chat.

## Risks

- dev3 cannot tell what an agent never marked. The grey line only shows that something happened. A reminder at the end of a run was left out of the first version on purpose.
- Four kinds do not stop a poor choice among them. Read real lists before adding a rule.
- Once closed, an entry is in the Session tab. A phone has no Session tab, so there it shows again only below the next news.
- A merged pull request whose task is not completed is not counted.

## Alternatives considered

- **A line of its own above the questions**, and **three lines in sight without a click**: drawn in the app and shown to the user, who chose the tab.
- **"You missed" as the name:** in Spanish and Portuguese it reads as "you got lost" and "you lost".
- **A number on the board card:** the bell there already means "needs you".
- **A limit per hour:** it punishes a bad hour, the one time there is much to say.
- **Presence kept on the host:** a file or a record at every glance away, for one grey line.
