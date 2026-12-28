# When a dev3 Agent draws a chart without being asked

Superseded in part on 2026-12-28 by `decisions/2026/12/28/start-text-says-each-rule-once.md`: `SKILL_INLINE_CHARTS_HARNESS` is gone. The skill-list line of `dev3-charts` names the fields of a plain chart.

## Context
Balanced and Rich already mentioned charts, yet agents answered trends and comparisons with tables and lists of numbers. The user wants charts by default where they help, with Minimal unchanged.

## Investigation
The prompts pointed the other way. Balanced listed "metrics, counts, percentages and before/after results" and "comparisons" as jobs for `dev3` blocks, and gave charts one conditional sentence later ("when the shape matters more than the individual numbers"). The system-prompt section and the `dev3-charts` listing said what can be drawn, not when, and any chart first needed a 12 KB skill, which a context cleanup removes.

## Decision
- One shared rule, `CHART_CHECK` + `CHART_LIMITS` in `src/shared/harness-response-style.ts`, used by Balanced and Rich only: a check before answering, a countable trigger (the pattern in three or more comparable values), one positive example, and the cases that stay text. The block lists no longer claim the same numbers. Rich also lets the chart lead. Minimal is byte-identical, so its chats are not even re-told.
- Nothing new is injected. The style message is re-sent only when its exact words are missing (a new build, a changed level, a compaction or context edit), and the meter clause names the trigger on every call ([`harness-response-style-as-conversation-message`](../20/harness-response-style-as-conversation-message.md)).
- `SKILL_INLINE_CHARTS_HARNESS` carries one minimal `echarts` fence, so a plain line or bar chart needs no skill read and survives any cleanup. It stays level-neutral: the style says how readily to draw.
- The `dev3-charts` description, which stays listed after the skill is unloaded, starts with the triggers.

## Risks
- Tests prove what the model is sent, not what it does. Over- or under-charting shows only in real chats; tune the threshold and the exclusions first.
- Each running Balanced or Rich chat gets the new words once, and the new protocol text costs one uncached prefix, as any protocol change does.
- The meter clause stays in context for every call, so each word there is paid per call.

## Alternatives considered
- **A detector that adds a hint when a tool result holds a series:** guesses the point of a reply from data, adds messages and noise.
- **The rule in the system prompt:** it would push Minimal chats too, or make the prompt differ by level and lose its cache on a change.
- **Stronger words only in the meter:** paid on every call, and the block list would still contradict it.
