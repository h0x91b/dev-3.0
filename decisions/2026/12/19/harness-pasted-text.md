# Pasted text as chips in a dev3 conversation message

## Context

Attachments slice A2: a long paste in the dev3 composer becomes a chip instead of filling the box. pi has no text-attachment type, so the text must reach the model inside the prompt string, and the stored user message is that whole string. The view must still show the typed words and the chips apart, without parsing anything out of text (review 2575 B1: text that imitates a structure must never become one).

## Decision

- **The host builds the prompt.** `composePrompt` (`src/bun/harness/prompt-pastes.ts`) joins the typed text and each paste under a `Pasted text (N lines):` header, fenced one backtick longer than the paste's longest run, with a fixed `\n\n` between pieces. The renderer sends raw strings (`pastes: string[]`); `checkPromptPastes` checks shape, count (8) and length before anything scans them. The composed prompt counts against `MAX_MESSAGE_CHARS` through one `composedPromptLength` (`src/shared/harness-conversation.ts`), taken before anything is built or hashed; the composer's tray and Send use the same count, so both sides refuse at the same character.
- **The split is by record, never by parse.** `run-start` records each piece's kind, length and sha256 (`prompt`), like inbox turns. `splitComposedPrompt` (`user-parts.ts`) walks exact lengths and checks each hash; only a full match yields parts. A message that only looks like one stays plain text. `pastedBody` reads the paste out of a piece only after its hash matched.
- **The wire carries sizes, not text.** A split message ships `text` = the typed words and `{ kind: "pasted", index, lines, chars }` parts; `readHarnessPastedText` reads one paste on demand (`pastedTextOf`), so a large paste is not re-sent on every transcript read (trap 6). The trade: `message.text` of a split message is no longer pi's stored string, so the view and the edit box show the typed words beside the chips. `dev3 peek` stays on pi's stored prompt, paste bodies included, so an agent peeking reads what the model read.
- **Thresholds:** 20 lines or 2,000 characters, in `src/shared/harness-conversation.ts`. No "paste as text" action yet: a removed chip and a re-paste into a short box is the escape hatch.

## Risks

- A message whose prompt pi rewrites (a prompt template, say) no longer matches its record and shows as one block of text, chips lost. `/skill:` messages match, because the transcript collapses pi's expansion before the split.
- Pastes stay in the session file for good, as images do.
- A tab is named by the message's time to the second; two messages within one second would share a name, which a turn in between makes practically impossible.

## Alternatives considered

- **Pasted parts carry their text.** Rejected: every read would carry every paste, as `fitTranscriptBudget` trims assistant blocks only.
- **Parse the header and fences back out of the stored text.** Rejected: B1 forbids it; any typed message could forge a chip.
- **Upload pastes as worktree files.** Rejected for the same reasons as images: a tool call to read them, and branch pollution.
