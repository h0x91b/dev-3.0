# Favorites carry dev3's effort as part of their identity

Partly superseded on 2026-12-22 by `decisions/2026/12/22/favorite-switches-dev3-account.md`: an account without the favorite's model now switches to one that serves its provider; the toast remains when none does.

## Context

`decisions/2026/07/11/agent-favorites.md` made a favorite a thin `(agentId, configId)` pointer. That holds for terminal agents, whose presets bake effort in ("Auto (Fable 5, Medium)"). dev3 Agent picks effort in a separate Effort row (`LaunchVariant.harnessThinkingLevel`), so a favorite could not remember it. Its model lives inside the configId (`<mode>|model=<provider>/<id>`), which `resolveFavoriteChips` matched only against static presets, so such favorites were saved but never listed.

## Decision

`FavoriteAgentConfig` gains an optional `harnessThinkingLevel`, and it is part of the identity: the same model at two efforts is two favorites (`samePair` in `src/shared/favorites.ts`). Absent means Default; the picker saves and compares the effort the launch would send, so a pick made before the model list loads keeps its level. Applying a favorite on an account that keys its model under another provider uses that entry (`sameModelOn`, shared with the dev3 chat's account switch); an account that does not list the model at all keeps the selection and shows a toast, never a different model. A favorite applied before its list is loaded is remembered (`appliedFavorite` in `AgentConfigPicker.tsx`) and resolved by the same rules when the list arrives: on a miss, the selection it replaced comes back. Auto-pick never replaces an applied favorite. `resolveFavoriteChips` resolves through `findAgentConfig`, so model-carrying ids list. Applying a dev3 favorite sets the Effort row; usage counts per launch effort, including `addHarnessChat`. A launch under another provider key counts toward the exact favorite if there is one, else the top-ranked favorite with the same mode, model id and effort (`launchedFavorite`), which is the row the menu shows. The dev3 sign-in account is deliberately not saved: it changes more often than model and effort and would make favorites go stale.

## Risks

An older app version on the same machine sanitizes favorites with its own field list and drops `harnessThinkingLevel` when it re-saves settings; the favorite survives as a Default-effort one. Each effort takes one of the 10 slots.

## Alternatives considered

- A separate favorites group at the top of the Model dropdown: rejected, a second surface for the same list, and a dropdown belongs to one harness while a favorite can switch harness.
- Effort as a non-identity override (one favorite per model, last effort wins): rejected, users rotate one model at two efforts.
