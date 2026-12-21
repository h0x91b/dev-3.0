# `--until ci,merged` is stored as a `ci` watch, and watches are keyed by subscriber

## Context

An agent often waits for "CI finished or merged, whichever comes first". A `ci` watch already ends on merge or close before it reaches a CI verdict, so that wish needs no new behaviour, only a label and a next-step hint. The task data in `~/.dev3.0/` is shared with older installed versions, which must keep reading it.

## Decision

`ci,merged` is stored as `until: "ci"` plus `alsoMerged: true` (`src/shared/pr-watch.ts`, `prWatchLabel`). An older version reads it as a plain `ci` watch, which behaves the same. Upsert (`upsertPrWatch` in `src/bun/pr-watch.ts`) replaces by stored kind, target and subscriber identity (`prWatchSubscriberKey`), so `ci` and `ci,merged` of one agent replace each other, while a next-step hint run by another agent cannot steal that agent's watch.

## Risks

An older version that does not know `alsoMerged` may drop it when it rewrites the watch, turning it into a plain `ci` watch: same behaviour, only the label and the re-watch hint differ. Watches made from different panes no longer replace each other, so two agents in one task each hold a watch on the same PR and each get their own message; a watch is replaced only from the pane that made it.

## Alternatives considered

A new stored kind `ci,merged` was rejected: an older evaluator would treat an unknown kind as merged-like and report failures only, never a green CI. Two stored watches, `ci` and `merged`, were rejected: the combined request is one-shot, and a hidden merge watch left behind after the CI verdict would keep messaging an agent that never asked for it.
