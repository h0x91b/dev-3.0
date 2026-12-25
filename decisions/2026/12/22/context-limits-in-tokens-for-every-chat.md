# Context limits in tokens: one set for every dev3 chat, with an exception per chat

> Superseded in part on 2026-12-25 by `decisions/2026/12/25/agent-context-size-in-tokens-to-compaction.md`: the agent's meter names the compaction point, not the ceiling, and no percentages.

> Superseded in part on 2026-12-24 by `decisions/2026/12/24/claude-context-limits-in-tokens.md`: without a set, Claude on a 1M window runs 100k / 550k / 600k / 1M, so its requests are no longer byte-identical to before.

## Context

GPT-6.3 Astra on ChatGPT runs fixed numbers (`chatgpt-astra-token-window`), and Settings holds percents per account and model. The user wanted to change the four points where they pick the model: cleanup target, cleanup start, compaction, and the most one request may hold.

## Decision

- **Scope.** One shared set for all dev3 chats, or a chat's own when "Only in this chat" is ticked. Neither is per model. Clearing the box returns the chat to the shared set and copies its numbers nowhere.
- **Storage.** The shared set is `~/.dev3.0/harness-context-budget.json` (`context-budget-store.ts`); a chat's own is `harnessContextBudget` on its task or chat entry. Both are additive: an older dev3 ignores them. A save names the state it was made over; if another window saved first, nothing is written and the editor says so.
- **Stored and acting numbers are separate.** `budgetOnModel` (`src/shared/harness-context-budget.ts`) fits the stored set to one model, the same way on the host, in the worker and in the editor. A smaller window lowers what acts, never what is stored, and the editor names the reason. The order target < cleanup < compaction < ceiling holds after every restriction.
- **Sliders, by 5,000, no typing** (`LimitSlider.tsx`, `limitRanges`). All four share one scale that ends at the model's exact maximum, unrounded; a slider halts at its neighbours and at the answer reserve. An exact default between two steps is a stop of its own. They stand on the acting numbers. Apply stores the moved ones and keeps every other stored number, unless it breaks the order or stops a moved one from acting; then the fewest possible take their acting value (`mergeLimits`). The editor shows the exact set before Apply.
- **pi's `reserveTokens`.** With no set, it decides compaction as before. With one, it can only compact earlier; `enabled: false` still turns compaction off.
- **Highest ceiling.** The account's listed maximum, lowered by a learned refusal; dev3's 600k when the list names none; for other models the listed window. The editor says which, and never calls it proven.
- **When it applies.** From the next turn. The turn runs with `contextWindow` = ceiling, so pi, the guard and the meter share one window.
- **Past meter lines stay as sent.** They are rendered again for each request, and name the window. `LimitsRecord.shown` / `shownBefore` pin it once a user's ceiling differs from the standard one, so the cached prefix survives. Without a set, requests are byte-identical to before.
- **Gauges.** They measure against what the next turn runs with, not the last turn's record, so Apply and Reset show at once (`withBudget`). A saved model or account also reaches the Session and Context tabs in the window (`shareChoice`).

## Risks

- A larger ceiling may be refused by the provider: that costs one request, then `learnCap` lowers the window for 7 days. Input above 272k costs double on the OpenAI API; its effect on ChatGPT plans is undocumented.
- A chat already over a new compaction point is summarized with the next message. The editor says so before Apply.
- Settings percents have no effect while a token set acts. The Settings panel says it.

## Alternatives considered

- **Exact number fields.** Built first; the user chose sliders.
- **Per model, or per account and model.** Rejected by the user: one set is easier to hold in mind.
- **Four rows in the main popover.** It is already full; one row with the compaction point opens the editor in place.
- **Writing fitted numbers back.** Opening a small model once would shrink the limits of every chat.
- **Copying a chat's numbers to all when the box is cleared.** A quiet change to every other chat.
