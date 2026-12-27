# In a plain folder, a permission question about files is asked in plain words

## Context

The first job of a newcomer runs in Ask mode, so the agent asks before it writes a file. The card showed the tool's name and its arguments as JSON. Someone who is not a programmer cannot judge that, and a question he cannot judge is no protection.

## Decision

- When every call of the batch is `write` or `edit`, and the task works right in the user's folder (`taskUsesWorktree` is false), the host adds the file to each call: its path, whether it exists, whether it lies outside the folder, and the whole new text or each before and after.
- The plain card is built from the same text the full card shows, never from another source. Any argument it does not know, a path pi reads differently from how it looks (`@`, `~`, `file:`), or an invisible character in the path keeps the full card. So the plain card never says less than the full one.
- Links are followed: a path through a link that leaves the folder counts as outside, and shows where it really goes.
- One command gets a plain heading and a line on what a command can do; the command itself shows as before.
- Only new files inside the folder make Yes the main button. Replacing, changing and saving outside keep it second-rank, like every other approval.
- A CSV shows as a table only when that hides nothing: no quotes, one separator, the same number of columns in every row. Otherwise its text shows.
- Whether the file exists is read when the card is shown, not when the user answers.

## Notifications

The host writes its reasons in English and does not know the window's language. `shared/attention-reasons.ts` writes them and reads them back, so the window says them in the user's language, badges stored earlier included. The desktop app's own system notifications still come from the host in English.

## Risks

- A file can appear between the question and the answer, so "new file" may be old news. The hash check still binds the answer to exactly these arguments.

## Alternatives considered

- **A plain sentence above the JSON:** the JSON still asks to be understood.
- **Plain words in git projects too:** programmers there read the call itself, and the change would touch every user.
