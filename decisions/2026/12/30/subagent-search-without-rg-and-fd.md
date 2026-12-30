# A read-only subagent searches without rg and fd

## Context

pi runs its `grep` only through `rg` and its `find` only through `fd`, and downloads whichever is missing. dev3 sets `PI_OFFLINE=1` (`src/bun/harness/privacy.ts`), and `ensureTool` in pi's `utils/tools-manager.js` then returns nothing. On a machine without them both tools failed. A read-only subagent (`scout`, `vision`) has only `read`, `grep`, `find` and `ls`, so it could not search at all.

## Decision

`src/bun/harness/file-search.ts` gives a read-only subagent its own `grep` and `find`, each only when pi would not find the program. Names, parameters and output format stay pi's. `PI_OFFLINE` stays on.

- **`grep` is `git grep --no-index -P`**: it works outside a repository, keeps `.gitignore`, and takes nearly the same patterns as `rg`. It is a process, so Stop ends it and a slow pattern does not hold the thread of every chat on the account.
- **`find` is a folder walk** plugged into pi's own `find`, with the `ignore` and `minimatch` packages already in the bundle. `git ls-files` needs a repository and does not enter nested ones.
- **No silent miss.** Git skips links, files its attributes call binary (lockfiles, snapshots) and files it cannot read, and still ends as if nothing matched. So a named link is followed, `-a` plus dev3's own zero-byte check replaces `-I`, and git's stderr reaches the subagent. A line break or look-around in a pattern is refused, since git would answer "no match". `rg` refuses them too, but takes `\n` beside other choices, as in `[;\n]`.
- A folder the repository ignores is searched whole when it is the one asked for.
- pi names these tools `<sdk:grep>` and `<sdk:find>`, so `approvals.ts` lists them as reading only. pi also puts them before an extension's tool of the same name, so a name an extension registered is left out.

## Risks

- With a `glob`, `rg` also searches ignored files that match it. The fallback does not.
- The walk reads `.gitignore` files and `.git/info/exclude`, not the user's global ignore file.
- `^` misses the first line of a file that starts with a byte order mark. A pattern with nested repetition, `(\w+\s*)+\(`, can end with git's "match limit exceeded" error, and a dense one is much slower than in `rg`.
- `rg`'s class arithmetic (`[a-z&&[^x]]`) and `\b{start}` mean something else to git, without an error.
- UTF-16 files are not searched, and outside a repository `.gitignore` still counts. `rg` differs in both.
- In a folder whose `.git` is broken, `grep` fails with git's error. Without git, `find` works and `grep` fails.
- git built without PCRE refuses `-P`; the subagent then reads git's own error. Apple's git has it.
- Other agents keep pi's tools: they have `bash`, and `grep` and `find` are off for them by default.

## Alternatives considered

- **Ship `rg` and `fd`:** two more binaries to fetch, sign and update for every platform, for what git already does.
- **Tell the user to install them:** a subagent would still fail first, and the user would have to act.
- **Turn `PI_OFFLINE` off:** it would let pi download programs and also refresh its catalog and check for versions.
- **Search text in JavaScript:** one bad pattern would block every chat on the account.
