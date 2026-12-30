# "Everything except" is its own key and uses git's pattern mode

## Context

The Worktree File Filter could only list the folders to keep. To leave out one huge folder, a user had to name every other one, and a folder added later, or a hidden one such as `.claude`, was missing without a word.

## Decision

- A new key, `sparseCheckoutExclude`. A mode flag over `sparseCheckoutPaths` was rejected: an older dev3 on the same `~/.dev3.0` or repository would ignore the flag and check out only the folder that must be left out. An unknown key is ignored, so an older version keeps doing what it did before.
- While the list has an entry, `sparseCheckoutPaths` is ignored, whichever layer it comes from. `[]` counts as set, so a higher layer, or the "Only these folders" button, can turn an exclusion off.
- `sparseCheckoutEnabled` stays the switch for both.
- The rules are `/*`, `!/folder` for each entry, then `/.dev3` (`exceptFoldersRules`, `src/shared/left-out-folders.ts`). Git's cone mode can only name folders to keep, so a folder that arrives with a later rebase would stay off the disk.
- `leftOutFoldersNotice` reads the patterns back and asks git which of the folders the branch has. `git sparse-checkout add <folder>` works in this mode too: it appends a pattern, and the last match wins.

## Risks

- Git calls pattern mode discouraged because it matches every index entry against every pattern. With a handful of patterns it does not show: on 500,000 entries both modes made a worktree of 40,000 files in 5 s, and `git status` took 0.4 s against 0.3 s.
- Git's sparse index needs cone mode, so it is not available here. dev3 does not turn it on.
- `git sparse-checkout add big` appends an unanchored pattern, which also brings back a left-out folder of the same name elsewhere.
