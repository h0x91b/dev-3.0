# A decision sheet and a picture choice are kinds of ask_user, not new tools

## Context
An agent with six review findings either asked six questions or wrote a numbered list the user answered in prose. An agent with three mockups told the user to open three files. Both needed a card that collects a structured answer.

## Investigation
- Everything hard about a question (exactly-once delivery, the wait, dismissal, restart, two dev3 processes) belongs to `ask_user` and its ledger records (`ask-user-async-by-default`). A second tool would need all of it again.
- An older dev3 ignores fields it does not know. It shows such a question's title and options and accepts a plain answer, so the new fields are safe beside it.
- `readHarnessImage` reads the live worktree file. A picture the agent redraws after asking would change under the user's choice.

## Decision
- **`ask_user` takes `items` (2 to 8 decisions) or `pictures` (one image file per option)**, never both. A bad shape is refused whole, so the user never sees half a sheet.
- **The view sends indexes and the user's words only.** `composeAnswer` (`src/bun/harness/question-answer.ts`) builds the agent's text from the host's own record and stores the picks beside it for the chat.
- **A sheet goes in one send, complete.** A recommendation is marked, never preselected. A pick is an answer in the chat: it runs nothing and grants nothing, and the tool's guidelines say so.
- **dev3 copies each picture when it asks** (`question-pictures.ts`, under the conversation's own directory) with its hash in the ledger. The card and the later record show the copy. If the file changed by the time of the answer, the agent is told and given the copy's path.
- **Any image path the agent could `read` is allowed.** `read` is not gated, and only the user sees the bytes. The view names a question and an index, never a path.
- **Looking is not choosing.** A press on a picture or its magnifier opens the viewer; only the radio or its caption picks, and only Send sends. In the record a picture can only be opened.
- The dock gives these two kinds up to 65% of the pane instead of 33%.

## Risks
- Copies stay until the task is deleted: at most 4 MB each, six per question.
- In an older dev3 a sheet shows only its title, so the answer there is free text.

## Alternatives considered
- **A `decision_sheet` tool:** a second path for waiting, timeouts and delivery.
- **Rendering a form from Markdown in the reply:** the host would have no record of what was asked, and scrolled-away forms would still be live.
- **Allowing a partly filled sheet:** the agent would have to guess whether a blank means "no" or "not seen".
- **Showing the live file with no copy:** the record would later show a picture the user never chose.
