# A plain folder works directly first, and Git saves only a list the user saw

## Context

A person without Git added a folder with three files. The main button, "Initialize Git and add", made a first commit holding only dev3's placeholder, so every task's worktree had none of his files. Working in the folder itself was offered only after Cancel.

## Decision

- `PlainFolderDialog.tsx` asks once for all picked folders Git keeps nothing of. "Work directly in this folder" (`gitWorkflow: false`) is the primary action; Git is the second.
- The Git choice shows a list first. `planFirstVersion` (`src/bun/first-version-plan.ts`) lists the folder through a throwaway repository in the temp dir, so ignore rules apply and nothing is written into the folder. Left out, with the reason: names and contents that look like a secret, files over 50 MB, `node_modules` and virtual environments, ignored files, nested repositories. Over 10,000 files or 500 MB the Git choice is refused.
- `initAndAddProject` recomputes the plan and commits only when its id equals the one the user approved; otherwise the new list is shown. Only listed paths reach `git add`, through the private index of `init-git-in-place-through-a-private-index`.
- The list separates items agents will not see from items every task still gets a copy of (`WELL_KNOWN_CLONE_PATHS`, such as `.env`), because both are true of today's worktrees.
- A folder inside a bigger repository that keeps none of its files (`untrackingParentRepo`) is treated as a plain folder without the Git choice: a worktree of the parent would hide the files the same way. Projects already added are not checked.
- `getProjects` no longer migrates settings into `.dev3/config.json` and `.gitignore` of a folder with the git workflow off.
- A repository without a commit keeps its old question in plainer words, plus "Work directly in this folder". `dev3 projects add --init` keeps the placeholder-only commit and says so.

## Risks

Secret detection is by file name and known token formats and can miss one; the dialog says so and shows the full list. A left-out file is missing from tasks until the user commits it. A failure after `git init` leaves a repository without a commit, which the next attempt offers to finish.

## Alternatives considered

- `git add -A`: commits secrets and gigabytes unseen.
- Clone paths for the user's files: they would stay untracked in every worktree and never show in a diff.
- Only a clearer warning: the person still ends with an agent that sees nothing.
