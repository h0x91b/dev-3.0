# A read-only subagent searches without rg and fd

## Context

pi runs its `grep` only through `rg` and its `find` only through `fd`, and downloads whichever is missing. dev3 sets `PI_OFFLINE=1` (`src/bun/harness/privacy.ts`), and `ensureTool` in pi's `utils/tools-manager.js` then returns nothing. On a machine without them both tools failed. A read-only subagent (`scout`, `vision`) has only `read`, `grep`, `find` and `ls`, so it could not search at all. `reviewer` has `bash` beside the same four, two of which always failed. Since `decisions/2026/12/31/windows-portable-git.md` the Windows app brings `rg`, but not `fd`.

## Decision

`src/bun/harness/file-search.ts` gives these subagents their own `grep` and `find`, each only when pi would not find the program. Names, parameters and output format stay pi's. `PI_OFFLINE` stays on.

- **One walk decides what may be read**, for both tools. In the tree it applies `.ignore`, the tool's own file (`.rgignore`, `.fdignore`) and `.gitignore` in the order `rg` and `fd` do, and git's rules start afresh in a nested repository. Git's own reading is not used: it can call the root of a repository ignored, knows no `.ignore`, and carries outer rules into nested repositories. A rule file that cannot be read closes its folder.
- **What the user hides stays hidden.** The files the user keeps outside the tree are `core.excludesFile` or git's default file, `.git/info/exclude`, the `core.excludesFile` of the repository's own settings, and for `find` also `fd/ignore`. Each is judged by itself, before any rule in the tree: a `!` in `.gitignore` or `.ignore`, or in another of these files, never brings back what one of them hides. This is stricter than git, `rg` and `fd`, where the file nearest to the name wins and a repository can undo what its user hides. A maintainer asked for it in review: a subagent shows what it reads to a model, so a file hidden once too often costs less than one shown.
- **Rule files are read only where they belong.** In the tree: regular files, never through a link. A `.git` file or link may name any folder, so the folder has to be provably this repository's: it lies in the repository or in the git folder of one around it (a submodule), or it is a worktree's folder that names the worktree back. A `commondir` file is accepted only in such a worktree folder, and only when it leads to the fixed place two folders up. A git folder that exists but is not proven is not used, and its repository is not searched: its rules are unknown, and searching on would show what they hide. Inside a larger search only that folder is left out. The same goes for a `.git` that leads nowhere and for a repository git cannot open: which rules and conditions apply there is unknown. An `info/exclude` that is a link is not followed and ends the search of its repository with a message: searching on would show what it hides.
- **The user's files are found anew for every repository,** a nested one included, by the same steps as when it is searched directly, so both give the same result. Git reads the settings, with the repository as context: conditions (`includeIf`) and settings per worktree (`config.worktree`, only with `extensions.worktreeConfig`) count where git counts them. Pi runs `rg` with `--no-config`, so an ignore file named in `rg`'s own settings does not count, as with the real one. A `core.excludesFile` in a repository's own settings counts when it lies in that repository or its main worktree, and ends the search when it leads outside.
- **"Not set" is believed only from a git that ran cleanly.** Git is told which proven git folder to use and never looks for a repository itself, since a committed folder can look like a bare one. `git config` says "not set" even in a repository it cannot open, so `git rev-parse` has to open it too. When the user's own file is broken, git is asked again without it, still in the same repository. A settings file that is broken, closed, a link in a repository, or not read to its end in 10 seconds ends the search with a message. When git is missing or only the user's own file is broken, a plain `excludesFile` line is read without it, and anything less plain (an `include`, a value over two lines, settings in the environment) or, without git, settings per worktree, ends the search instead of guessing.
- **`grep` is `git grep -P` over a list of files**, 5,000 at a time. The list is a git index written into an empty temporary repository, which is removed afterwards. Git opens exactly what an index lists and never looks at a folder itself, so a hidden file is neither read nor named in an error, however many there are. Paths as arguments do not work: git goes through the whole folder and holds every file against every path. It works outside a repository, ignores the user's git settings, and takes nearly the same patterns as `rg`. It is a process, so Stop ends it and a slow pattern does not hold the thread of every chat on the account.
- **The walk keeps one folder's list at a time**, lets go of each entry once it is handled, and collects its garbage every 20,000 entries. Bun has no way to read a folder in parts: its `opendir` (1.4.4) lists it whole before the first entry. So a folder whose own size is over 32 MB, about a million entries on a Mac, is not entered and is reported. Measured with `find` and no match: 28 MiB for 100,000 files in one folder, 63 to 76 MiB for 500,000, 108 MiB for 990,000. With names of 246 characters it is 350 to 360 MiB for 960,000, the most the limit lets through.
- **`find` is that walk** plugged into pi's own `find`, with the `ignore` and `minimatch` packages already in the bundle. `ignore` must stay at 7.0.18 or newer: 7.0.8 reads a lone `!` as "hide nothing", misses `/**`, and does not hide `aws-secret.json` for the rule `*secret*.json`. `git ls-files` needs a repository and does not enter nested ones.
- **`grep` says what it missed.** Git skips links, files its attributes call binary (lockfiles, snapshots) and files it cannot read, and still ends as if nothing matched. So a named link is followed, `-a` plus dev3's own zero-byte check replaces `-I`, and git's stderr reaches the subagent. A file name git cannot be asked for is reported. A line break or look-around in a pattern is refused, since git would answer "no match". `rg` refuses them too, but takes `\n` beside other choices, as in `[;\n]`.
- A folder the rules hide is searched when it is the one asked for. Rules that name files in it still count.
- Both tools end with a note that names each folder or repository left out, up to 20, before the reasons. Without it a subagent would take a partial result for a whole one.
- pi names these tools `<sdk:grep>` and `<sdk:find>`, so `approvals.ts` lists them as reading only. pi also puts them before an extension's tool of the same name, so a name an extension registered is left out.

## Risks

- With a `glob`, `rg` also searches ignored files that match it. The fallback does not.
- An index is written by dev3 itself (version 2, a documented format), because `git update-index` refuses some names and would be one more process per list.
- Windows gives a folder no size, and some file systems (ZFS) count it otherwise, so there the limit on a huge folder may not apply.
- A file that a repository deliberately takes back from the user's list (`*.log` there, `!keep.log` in `.gitignore`) is not found, without a word, though git tracks it. Asked for by name, it is still searched.
- Git is started twice for every nested repository: 2.5 s for 100 of them, measured on a Mac.
- A context line that starts with digits and a zero byte is shown as a match.
- Thousands of rules in one ignore file make the walk slow (5,000 rules and 5,000 files: 0.7 s), but other chats get their turn every 10 ms.
- A repository made with `git init --separate-git-dir` outside itself, one whose `.git` or `.git/info/exclude` is a link out of it, a worktree moved by hand (until `git worktree repair`) or whose main repository is gone, and one with an empty `.git` folder or a format this git does not know are not searched. `rg` and `fd` search them.
- A user setting under `includeIf "gitdir:..."` whose pattern goes through a linked folder does not count, since the real path is searched. Git counts it only after a shell went in through the link. `rg` and `fd` know no `includeIf` at all.
- `include.path` in a repository's own settings is followed by git wherever it leads, as in every git command. It can only change which ignore file is named, and that file must lie in the repository.
- When the computer's temporary folder is searched itself, the search can find its own temporary `HEAD` file there.
- A relative `GIT_CONFIG_GLOBAL` or `GIT_CONFIG_SYSTEM` is not found: git is started away from the searched folder.
- `git config --show-scope` needs git 2.26. An older git counts as one that cannot read its settings.
- Names in ignore rules are matched with their letter case, as by `rg` and `fd`, also where git would not care. `?` and `[!a]` stand for one letter, also an accented one; git and `rg` count its bytes.
- `^` misses the first line of a file that starts with a byte order mark. A pattern with nested repetition, `(\w+\s*)+\(`, can end with git's "match limit exceeded" error, and a dense one is much slower than in `rg`.
- `rg`'s class arithmetic (`[a-z&&[^x]]`) and `\b{start}` mean something else to git, without an error.
- UTF-16 files are not searched, and outside a repository the user's global file and a `.gitignore` in the searched folder or below still count. `rg` differs in both.
- A `glob` of `src/` finds what is inside; `rg` finds nothing for it. An unclosed `[` finds nothing; `rg` and `fd` call it an error.
- git loads each file whole: a 6 GB file took it 2.4 GB of memory, in its own process.
- A `.git` folder that cannot be read fails a search of its repository, and so does an unreadable ignore file above the searched folder, since they may hide files. `rg` searches on.
- A lone `!` line changes nothing, as for git and `rg`; `fd` takes it for "show everything". A slash-first pattern in the user's global files (git's, `fd/ignore`) counts from the repository, as for git; `rg` and `fd` count from the folder they run in. Braces work in `.ignore` and its like, not in `.gitignore`, as for git.
- Without git, `grep` fails and `find` works.
- git built without PCRE refuses `-P`; the subagent then reads git's own error. Apple's git has it.
- Other agents keep pi's tools: they have `bash`, and `grep` and `find` are off for them by default.

## Alternatives considered

- **Ship `rg` and `fd`:** two more binaries to fetch, sign and update for every platform, for what git already does. The Windows app ships `rg` now. Doing the same for both programs on every platform would replace this file.
- **Tell the user to install them:** a subagent would still fail first, and the user would have to act.
- **Turn `PI_OFFLINE` off:** it would let pi download programs and also refresh its catalog and check for versions.
- **Search text in JavaScript:** one bad pattern would block every chat on the account.
