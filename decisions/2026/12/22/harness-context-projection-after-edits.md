# The agent reads its context after an edit in the very next request, as an estimate anchored on the last reading

Extended on 2026-12-22 by `decisions/2026/12/22/superseded-system-text-leaves-the-request.md`: the projection also takes off superseded system text, without an edit too, and counts system text as the model's route sends it.

Extended on 2026-12-22 by `decisions/2026/12/22/harness-meter-lines-leave-with-an-edit.md`: the projection also takes off the old meter lines an edit leaves out, and `context_list` counts them as clearable.

## Context

A reply's usage describes the request before it. `context_edit` commits at `turn_end`, and the next request's meter line still quoted the reading that predates the edit, so an agent saw 211k, then 187k, then 163k one call late, and stopped early or cleaned too much. `context_list` was off by a third and more: 108k estimated where the provider counted 163k.

## Investigation

- The `context_list` gap is counting, not lag: the last reading and the projection covered the same request. The old sum was chars / 4 and left out pi's system `sections`, the tool schemas (`toolsAdded`), meter lines and the hidden part of thinking.
- Neither provider ships an exact local tokenizer for its current models, and a tokenizer's dictionary is megabytes. chars / 4 against o200k_base: JSON -34 %, a log -48 %, Russian -9 % (-52 % on Anthropic's published tokenizer).
- Two readings with no edit in between differ by exactly what came in. That is the provider's own price of those messages, already in the session.
- From GPT-6.2 on, OpenAI may withhold thinking that follows an edited prefix; pi records it in the reply's `diagnostics`.

## Decision

- `context-tokens.ts` is the one counter: text by script and shape, with weights fitted to those two tokenizers; images by the documented patch rules; a whole request by kind.
- `context-projection.ts`: now = last confirmed reading + what came in since - what the edits took out. A message two readings measured is priced at that cost (`measuredScales`), the rest at dev3's count, corrected halfway toward the last reading. Every estimate carries an error, and "reached" needs the whole error under the target.
- The projection exists only while an edit the provider has not counted changed something it did count. pi's own omission of a failed attempt is not one, so a retry says the same.
- It is stored in the call's stamp (`size`, `now`) and rendered from there: no sent line is ever rewritten. An older build ignores both fields.
- Meter words version 7 name the distance to the target from the projection, outside a cleanup too. A cleanup still ends only on a confirmed reading.
- `context_list` breaks the last request down by kind, fixed or clearable, and shows what dev3's count misses as `unassigned`, so rows always add up to the provider's number.

## Risks

- After a compaction, a model switch or an older build's calls there is no reading to start from: the count stands alone with a 20 % error. The error is a judgment, not a statistical bound.
- Withheld thinking is a guess until the reply: it is left out of the estimate and added to the error.
- The fresh meter line itself, 60 to 130 tokens, is in no estimate.
- The weights fit public tokenizers, one of them older than Anthropic's current models. A new tokenizer shows up as `unassigned` first; measured costs correct it.
- A line after an edit is about 45 tokens longer.

## Alternatives considered

- **A provider's count endpoint:** exact, but an extra request per edit, not on every sign-in, and the brief rules it out.
- **Ship a tokenizer:** megabytes, and still not the current models' own.
- **Subtract `freedTokens`:** counts requested edits, ignores what came in since, and carries chars / 4.
- **Scale everything by the last reading's ratio:** a fixed overhead then shrinks with each edit; it missed by 10k of 42k in the first version.
