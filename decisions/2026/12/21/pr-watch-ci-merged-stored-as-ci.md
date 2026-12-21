# `--until ci,merged` is stored as a `ci` watch, and watches are keyed by subscriber

## Context

An agent often waits for "CI finished or merged, whichever comes first". A `ci` watch already ends on merge or close before it reaches a CI verdict, so that wish needs no new behaviour, only a label and a next-step hint. The task data in `~/.dev3.0/` is shared with older installed versions, which must keep reading it.

## Decision

`ci,merged` is stored as `until: "ci"` plus `alsoMerged: true` (`src/shared/pr-watch.ts`, `prWatchLabel`). An older version reads it as a plain `ci` watch, which behaves the same. Upsert (`upsertPrWatch` in `src/bun/pr-watch.ts`) replaces by stored kind, target and the subscribing pane (`author.paneId`), so `ci` and `ci,merged` from one pane replace each other, an agent resumed in its pane replaces its own old watch, and a next-step hint run in another pane cannot steal that pane's watch. Unidentified subscribers (no author, e.g. on Windows) share one slot, as before. The full agent identity (`subscriberKey` in `src/bun/pr-watch-runner.ts`) only groups deliveries.

## Risks

An older version that does not know `alsoMerged` may drop it when it rewrites the watch, turning it into a plain `ci` watch: same behaviour, only the label and the re-watch hint differ. Watches made from different identified panes no longer replace each other, so two agents in one task each hold a watch on the same PR and each get their own message.

## Alternatives considered

A new stored kind `ci,merged` was rejected: an older evaluator would treat an unknown kind as merged-like and report failures only, never a green CI. Two stored watches, `ci` and `merged`, were rejected: the combined request is one-shot, and a hidden merge watch left behind after the CI verdict would keep messaging an agent that never asked for it.
