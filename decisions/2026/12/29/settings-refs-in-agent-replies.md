# `<settings:NAME>` in an agent's reply opens that place in Settings

## Context
An agent often has to send the user to Settings, and spelled the path in prose. The user asked for an element that opens the right place. Tips already declare such a target as data (`Tip.settingsSection`), and the UX bible forbids paths in prose.

## Decision
- **A reference token, like `<seq:N>`, not a new fence element or a tool card.** It works inside a sentence, in a list, in a table and in a ```dev3 block, under every response style, and the Markdown and block pipelines already carry such tokens. Old versions, terminals and transcripts show the readable token.
- **One list of names:** the category ids, the row ids of `SETTINGS_ENTRIES`, and `dev3-agent` for that agent's page (`src/mainview/settings-refs.ts`). `ask-dev3` prints the list from the same code, so it cannot go stale. An unknown name stays text.
- **The label is dev3's.** The label of a Markdown link to such a target is ignored: `[Free plan](settings:accounts)` reads "Settings → Accounts". Only text written for or by dev3 agents gets the button; a GitHub comment does not.
- **It only opens.** The click sends `OPEN_SETTINGS_SECTION_EVENT`, like a tip.
- **The way back:** a chat view is unmounted while Settings is open and used to open at its end. `useSettingsReturn` remembers the pressed button (chat, message, position, 30 minutes, in memory) and reveals it with the focus on it. Esc in Settings goes back when Settings was opened from a task; before, it always went to the dashboard.
- **The start text is unchanged.** One line is in `dev3-ui-blocks`, the full list in `ask-dev3`.

## Risks
- A renamed row id turns old buttons into text. Ids are internal names (`harness-mcp-servers`), so agents must read the list instead of guessing.
- A row that this platform or mode does not show opens its page without marking a row.
- A single account has no name: `accounts` opens the page.

## Alternatives considered
- **A `dev3://settings/…` link:** would let any program open Settings from outside and needs the backend resolver.
- **A tool:** costs a definition in every request, and cannot stand inside a sentence.
- **Exact pixel position on return:** the reply can reflow meanwhile. The message is centred instead.
