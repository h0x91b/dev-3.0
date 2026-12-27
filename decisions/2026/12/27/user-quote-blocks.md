# Quote blocks in the user's own chat messages

## Context
The user wanted lines between two `"""` (or `!!!`) lines to look like a quote in dev3 Agent chats. User messages are otherwise shown as typed, with no Markdown.

## Decision
`src/shared/user-quotes.ts` splits the text at draw time; nothing is stored and the prompt keeps its marks. `src/mainview/harness/UserText.tsx` draws it wherever the user's own words show. The inside is literal: no task refs become chips. One-line places (queue row, search snippet, topic name, stash strip) only drop the marks, so search reads the same words the page shows. A ``` fence that never closes runs to the end, as in Markdown, so a mark inside unfinished code stays code.

The message box is a textarea and cannot style text. `ComposerQuoteBackdrop.tsx` puts the same text, transparent, behind it, copying the field's computed type (its classes lose to global textarea rules), and only the block background shows.

## Risks
A `"""` docstring pasted outside a fence matches too; nothing is lost, since Copy message gives the source. Searching for `"""` does not find a drawn block's marks. A mark that opens before a ``` fence can close on a mark inside it, because a fence inside a quote is plain content.

## Alternatives considered
Rendering user messages as Markdown would change every existing message. Sending the block to the model in another form would break "sent as typed". A rich-text composer is far more than a tint needs.
