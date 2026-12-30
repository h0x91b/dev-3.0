# dev3 creates worktrees with four git checkout workers

## Context

In a repository of 468,000 files (4 GB) "Creating worktree" took about 97 s, 98% of it git writing files one after another. Git can write them in parallel (`checkout.workers`), but its default is one process.

## Investigation

Synthetic repository with the real file sizes (478,801 files, 4.1 GB), Apple M4 Max in normal use, load 13-32 at the start, order swapped in every pair:

| Pair | Ordinary | 4 workers |
|---|---|---|
| 1 | 62 s | 37 s |
| 2 | 97 s | 57 s |
| 3 | 139 s | 38 s |
| 4 | 74 s | 42 s |

dev3's own repository (9,345 files): median 1.1 s against 0.73 s. 50 files: 0.045 s either way, because git starts no workers below 100 files. An earlier single comparison found one worker per core no faster than four, and it drove the load to 91.

## Decision

- `checkoutWorkers` (`src/bun/git.ts`) gives `-c checkout.workers=4` to the command that writes the files: `git worktree add`, or `git reset --hard` when the Worktree File Filter is on. `git worktree add` hands it to its own `reset --hard` child through the environment. Nothing is written to a git config.
- A `checkout.workers` the user set in any git config wins: dev3 then adds nothing.
- A failed parallel checkout is cleaned up and run once more without the setting; with the file filter the `reset --hard` is repeated in place. There is no second run after a cancel, on a full disk, or when git refused before writing a file.
- The second run may delete the new branch of the first one: it did not exist before, and git did not report "already exists", so that attempt created it.

## Risks

- The gain was measured on macOS with an SSD. On a spinning disk or a network drive more workers can be slower; `git config checkout.workers 1` turns them off.
- Files with an external filter such as LFS are still written one by one.

## Alternatives considered

- **Copy-on-write clone of the main checkout:** no faster, and it brings along uncommitted changes and the wrong commit.
- **Write the setting into the repository's config:** it would change every pull and checkout the user runs there.
