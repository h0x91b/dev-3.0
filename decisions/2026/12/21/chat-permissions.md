# Change dev3 Agent permissions between tool batches

> Superseded in part on 2026-12-23 by `decisions/2026/12/23/foreign-review-bypass-default.md`: foreign code no longer enforces Ask. New launches on it start in Bypass, and a person can switch either way.

## Context

Creating or migrating a coordinator should propose Bypass permissions when no mode was chosen. A user also needs to correct a running chat without sending a message, losing the draft or answering a pending approval.

## Investigation

The existing config id stores mode and model together. The worker previously installed its approval gate only when the turn started in Ask, and switching away from Ask would have expired parked approvals.

## Decision

Use the existing Never ask value for Bypass. In `shared/coordinator-launch.ts`, inherit the general launch model but prefer an explicit choice for this coordinator, then Bypass. Foreign code enforces Ask. Existing sessions keep their stored choice.

The composer's settings chip calls the renderer RPC `setHarnessMode`. Merge mode or model under the task lock on the addressed chat, then publish the effective mode. The worker and its children read a shared atomic flag once per assistant tool batch in `harness/approvals.ts`. A pending batch retains its original decision, argument and expiry checks.

## Risks

A different host cannot publish to a running worker's memory, so it refuses changes while that host owns the turn. Separate dev3 confirmations and questions still require their own answers. This adds no agent command and makes no change to the on-disk format.

## Alternatives considered

A turn-start snapshot leaves long-running turns on stale permissions. Reading policy separately for every call could split one batch across two modes. Reusing an approval button to change permissions would conflate future policy with consent to a specific call.
