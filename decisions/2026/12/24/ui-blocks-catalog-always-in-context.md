# The inline UI catalog is always in a chat whose style uses blocks

## Context

The `dev3-ui-blocks` skill had to be read before the first block, and a cleanup or a compaction took it away unless the agent pinned it. In one week, 8 of 15 chats that drew blocks had never read it. Its text was about 4,100 GPT tokens (4,600 Claude), over half of it fifteen recipes.

## Investigation

- Over 14 days of local sessions no block, with the skill read or not, had markup stripped, a class dropped or a render refused. Chats that never read it drew few blocks and used only the simplest classes. So the gain is range and no wasted `read`, not fewer broken blocks. Whether a model writes better blocks with it was not measured against a provider.
- A system prompt section would hold the text too, but a style switch would rewrite the prefix of the whole chat.

## Decision

- **A standing skill** (`always` in `skill-lifecycle.ts`). `turn.ts` names `dev3-ui-blocks` for Balanced and Rich (`responseStyleUsesBlocks`). dev3 appends its text as the hidden `dev3.skills` message that already restores pinned skills, on the first turn and once after each cut that took it, at the same boundary as a pin. Nothing before it changes, so the cache holds. A visible current copy, however it arrived, means no second one.
- **Only dev3's own skill can stand**, so a project skill of the same name cannot put itself into every chat. Subagents and Minimal do not carry it. After a switch to Minimal the copy stays until the next cut, because removing it would cost the cache, and is not put back.
- **The user wins:** Unload or Hide in the Context tab keeps it out of that chat until they load it. The agent's `skill_unload` is refused with the reason.
- **It has no share in the pinned budget**, but a window where it would take over 10% goes without it.
- **A changed text** (an app update) is appended once. Copies of the old one leave with the agent's next cleanup.
- **The text is about 1,800 GPT tokens (2,000 Claude)**: five examples, each for nesting the class list cannot show. `inline-block-catalog.test.ts` checks that the class list equals `BLOCK_CLASSES`, checks the tags, attributes and each former rule, and caps the length. The system prompt no longer repeats the classes. `dev3-charts` stays on demand.

## Risks

- Each Balanced or Rich chat carries about 2,000 more tokens, cached after the first request, also when it never draws a block.
- The new system prompt wording costs a live chat one uncached prefix on models that take a single system prompt.
- A new class or rule must fit under the length cap: cut prose, do not raise it.

## Alternatives considered

- **In the system prompt:** simplest, but a style switch or a changed text is a full cache miss.
- **Inside the response style message:** one message less, but the text would repeat on every style switch and `skill_status` would not know it.
- **Pinning the skill automatically:** takes the user's pinned budget, and the agent can unpin it.
