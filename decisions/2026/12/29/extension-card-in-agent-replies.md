# An agent's reply can offer the install of an extension folder

## Context
A user writes an extension with dev3 Agent and then has to find its folder again in Settings. The user asked for an element in the reply that opens exactly that folder. The path comes from an agent, whose text can be steered by a web page it read, and an extension runs with every right dev3 has.

## Decision
- **`<extension path="…" />` in a ```dev3 block**, beside `<media>`: a path can hold spaces, and a card with a button needs a line of its own. The path is all the agent gives. Name, publisher, version, state and words on the card come from dev3 (`ExtensionCard.tsx`).
- **The host decides what may be offered** (`chatExtension` in `src/bun/chat-extension.ts`): it resolves links and returns the real folder, which the card and the dialog show in full. Refused: a chat on someone else's code, a folder in the worktree of any such task, a network path (looking at it would sign in to its server), a missing folder or a bad manifest. It installs and runs nothing.
- **One install flow, `useExtensionInstall`**, taken out of the Settings section: inspect, consent dialog, install bound to the inspected hash. The card reads the folder again on every click and always shows the dialog; Settings still skips it for code that is trusted already. Consent, hashes and "changed while you were reviewing it" are untouched.
- **States:** the same code installed shows no button and a link to the Settings row; other code under the same id shows the update button and the installed version.
- **`dev3 remote`:** the card says that installs happen in the desktop app. The host refuses to read the folder there.

## Risks
- The card reads a folder as soon as it is on screen. The read is capped at the size of a bundle and nothing is run.
- The name and publisher are what the manifest claims, as in the consent dialog today.
- "Someone else's code" is what the tasks say: a folder outside every worktree counts as the user's own.

## Alternatives considered
- **A tool that opens the dialog:** the agent, not the user, would start it.
- **A `<…>` token like `<settings:NAME>`:** no room for spaces in a path, and a card does not fit in a sentence.
- **Only a link to Settings:** works everywhere and exists, but leaves the search for the folder to the user.
