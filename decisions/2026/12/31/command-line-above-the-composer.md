# Background commands get the line above the message box

## Context
Sharing the buttons’ row saved 30px. Once My messages and Latest moved there too, a 335px title got 255px in a 1100px Russian chat and just 171px at 1440px when the news reappeared.

## Decision
Keep the decision dock and the subagent strip separate. Commands share the latter’s frame, one 28px desktop line including its border, gone when empty. The title itself opens Output; inline it wraps in place.

Hover or keyboard focus previews the named command above the row. Use the existing output read only while looking, with the runner’s last-write age, not a guess based on changed text. A declared service is not a command dev3 released after a long silence.

## Risks
The preview reads one tail per second, never one per list entry. Another process’s output stays unavailable. Escape dismisses the preview before the chat can stop a turn.

## Alternatives considered
Folding more buttons would still trade the news for a title. The new line costs 26px compared with the shared layout, offset on desktop by the 26px removed below the message box when the jumps moved.
