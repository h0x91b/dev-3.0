Superseded on 2026-12-31 by `decisions/2026/12/31/command-line-above-the-composer.md`: commands no longer share the buttons’ row.

Superseded on 2026-12-31 by `decisions/2026/12/31/message-jumps-share-the-chat-edge.md`: jump placement and the order in which row labels fold.

# Background commands share the row of the closed buttons

## Context
With no question open, the left side of the row with "While you were away" and "Decided for you" was empty or held the newest news, and the closed line of background commands stood under it: 75 px together. The user saw one shared row as a picture (45 px) and asked for it.

## Decision
- **When:** the bar holds only its closed buttons, no subagent runs, no extension fault stands between, and the commands are one closed line. Anything else brings the two rows back.
- **The elements never move.** `ChatStack` wraps the bar and the strip: `display: contents` for two rows, so percent heights and scrolling work as before, and a flex row for one. The bar is only drawn after the line. So focus stays, and nothing is mounted anew.
- **Nothing jumps:** the line is the last row either way and as tall as the shared row. When a question comes, it grows wider in place, and the buttons go up to the question's row.
- **Order of giving way:** the newest news text, then the shared row. The line keeps 20 rem at least. The width is measured with the buttons' names in full, so folding them never changes the answer.
- **A lone command** keeps Output and Stop as icons there, with its kind left out below 36 rem.
- **More parts may join** at the end of the bar: whatever carries `data-row-part` is counted.

## Risks
- `.harness-chat-view + …` rules in `conversation.css` have to look through the wrapper: a new element between the chat and the box needs its place in it.

## Alternatives considered
- **A container query alone:** the names' length differs by language, so no fixed width is right.
- **Rendering the buttons inside the strip:** they would be mounted anew at each question, and lose focus and tooltips.
