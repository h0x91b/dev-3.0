# Refuse Antigravity trust when a branch changes an unknown dot path

## Context

`isAgyWorkspaceTrusted` compared a list of known agent folders. Since `decisions/2026/12/22/agy-review-trust-any-cli-version.md` every CLI version is trusted, so a release that starts reading an unlisted folder, say `.agy/hooks.json`, could run hooks from a foreign branch without a question.

## Decision

`src/bun/agy-workspace-trust.ts` also lists every dot path the branch changes against the merge base with `origin/HEAD`, plus tracked files edited in the worktree. Any dot segment that is not on a short allow list withholds the grant, and agy asks its normal trust question. Git errors do the same. The checks for known agent folders are unchanged and stay stricter.

The list came from the dot paths tracked by the 180+ repositories checked out on the maintainer's machine. It keeps data files (`.gitignore`, `.editorconfig`, `.nvmrc`) and CI files. It leaves out what can hold agent settings or run code locally: `.vscode`, `.husky`, `.npmrc`, `.env`, linter and formatter configs that load plugins. `.github` is allowed only entry by entry (workflows, actions, templates), because real repositories also keep Copilot instructions, prompts and hooks there.

## Risks

- A PR that touches `.vscode` or `.eslintrc.js` gets the question again.
- An ordinary name such as `agents.toml` is not noticed; refusing those would refuse nearly every PR.
- An unknown dot folder already in the base is accepted while the branch leaves it alone, even if it calls a script the branch changed. Untracked files in unknown dot folders are not judged either: they come from this machine, not from the branch.

## Alternatives considered

Trusting only verified CLI versions needs an update per release, and a patch release can add a location too. Extending the list of agent folders still misses the next one.
