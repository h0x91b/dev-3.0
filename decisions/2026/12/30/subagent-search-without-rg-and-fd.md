# A read-only subagent searches without rg and fd

## Context

pi runs its `grep` only through `rg` and its `find` only through `fd`, and downloads whichever is missing. dev3 sets `PI_OFFLINE=1` (`src/bun/harness/privacy.ts`), and `ensureTool` in pi's `utils/tools-manager.js` then returns nothing. On a machine without them both tools failed. A read-only subagent (`scout`, `vision`) has only `read`, `grep`, `find` and `ls`, so it could not search at all.

## Decision

`src/bun/harness/file-search.ts` gives a read-only subagent its own `grep` and `find`, each only when pi would not find the program. Names, parameters and output format stay pi's. `PI_OFFLINE` stays on.

- **One walk decides what may be read**, for both tools. It applies `.ignore`, the tool's own file (`.rgignore`, `.fdignore`), `.gitignore`, `.git/info/exclude` and the user's global file in the order `rg` and `fd` do, and starts afresh in a nested repository. Git's own reading is not used: it can call the root of a repository ignored, knows no `.ignore`, and carries outer rules into nested repositories. Git is not asked about the repository either, since it refuses some. Rule files in the tree are read only when they are regular files, never through a link. One that cannot be read closes its folder.
- **`grep` is `git grep --no-index -P`** over the files the walk hands it, in groups. A folder of more than 200 files is handed over whole, since git holds every file against every path. Git is told to leave out the hidden entries in it, up to 200 of them, and any answer for a hidden file is dropped. A folder with a line break in a name is never handed over whole, since git's answer for that name could read like another file's. It works outside a repository and takes nearly the same patterns as `rg`. It is a process, so Stop ends it and a slow pattern does not hold the thread of every chat on the account.
- **`find` is that walk** plugged into pi's own `find`, with the `ignore` and `minimatch` packages already in the bundle. `ignore` must stay at 7.0.18 or newer: 7.0.8 reads a lone `!` as "hide nothing", misses `/**`, and does not hide `aws-secret.json` for the rule `*secret*.json`. `git ls-files` needs a repository and does not enter nested ones.
- **`grep` says what it missed.** Git skips links, files its attributes call binary (lockfiles, snapshots) and files it cannot read, and still ends as if nothing matched. So a named link is followed, `-a` plus dev3's own zero-byte check replaces `-I`, and git's stderr reaches the subagent. A file name git cannot be asked for is reported. A line break or look-around in a pattern is refused, since git would answer "no match". `rg` refuses them too, but takes `\n` beside other choices, as in `[;\n]`.
- A folder the rules hide is searched when it is the one asked for. Rules that name files in it still count.
- `find` only logs a folder it could not read when it found something elsewhere: pi's `find` has no place for a note.
- pi names these tools `<sdk:grep>` and `<sdk:find>`, so `approvals.ts` lists them as reading only. pi also puts them before an extension's tool of the same name, so a name an extension registered is left out.

## Risks

- With a `glob`, `rg` also searches ignored files that match it. The fallback does not.
- One git process takes at most 2,000 paths, and each folder of more than 200 files gets its own, so a large tree takes longer than with one call: 0.8 s against 0.3 to 0.6 s on this repository.
- Names in ignore rules are matched with their letter case, as by `rg` and `fd`, also where git would not care. `?` and `[!a]` stand for one letter, also an accented one; git and `rg` count its bytes.
- `^` misses the first line of a file that starts with a byte order mark. A pattern with nested repetition, `(\w+\s*)+\(`, can end with git's "match limit exceeded" error, and a dense one is much slower than in `rg`.
- `rg`'s class arithmetic (`[a-z&&[^x]]`) and `\b{start}` mean something else to git, without an error.
- UTF-16 files are not searched, and outside a repository the user's global file and a `.gitignore` in the searched folder or below still count. `rg` differs in both.
- A `glob` of `src/` finds what is inside; `rg` finds nothing for it. An unclosed `[` finds nothing; `rg` and `fd` call it an error.
- git loads each file whole: a 6 GB file took it 2.4 GB of memory, in its own process. In a folder of more than 200 files with more than 200 hidden entries, it also reads the rest of the hidden ones: one it cannot open is named in the note, and one that breaks a slow pattern ends the search.
- A `.git` folder that cannot be read fails a search of its repository, and so does an unreadable ignore file above the searched folder, since they may hide files. `rg` searches on.
- A lone `!` line changes nothing, as for git and `rg`; `fd` takes it for "show everything". A slash-first pattern in the user's global file counts from the repository, as for git; `rg` and `fd` count from the folder they run in. Braces work in `.ignore` and its like, not in `.gitignore`, as for git.
- Without git, `grep` fails, and `find` works but does not know a global ignore file named in git's settings.
- git built without PCRE refuses `-P`; the subagent then reads git's own error. Apple's git has it.
- Other agents keep pi's tools: they have `bash`, and `grep` and `find` are off for them by default.

## Alternatives considered

- **Ship `rg` and `fd`:** two more binaries to fetch, sign and update for every platform, for what git already does.
- **Tell the user to install them:** a subagent would still fail first, and the user would have to act.
- **Turn `PI_OFFLINE` off:** it would let pi download programs and also refresh its catalog and check for versions.
- **Search text in JavaScript:** one bad pattern would block every chat on the account.
