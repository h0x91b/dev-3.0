# AGENTS.md

House rules for every agent and human in this repo. `CLAUDE.md` is a symlink here; keep it one. This file holds the rules that always apply. **Before touching an area in the routing table, read its guide**: the guide's rules bind just as much.

dev-3.0 is a terminal-centric project manager for AI agents: a Kanban board where every task gets a git worktree and a terminal. Bun + **Electrobun (not Electron)**, React 19, Tailwind, Vite. It ships on macOS, Linux and Windows, as a desktop app **and** as a browser UI (`dev3 remote`). Terminals run in tmux or the native backend (the only one on Windows).

| Working on | Read first |
|---|---|
| Processes, RPC, state, board views, spawning, tmux, project scripts, key files | `docs/agents/architecture.md` |
| `~/.dev3.0/`, updates, external binaries | `docs/agents/data-and-updates.md` |
| Telemetry, notifications, any egress | `docs/agents/telemetry.md` |
| Product analytics, GA4 numbers, the daily report | `docs/agents/analytics-guide.md` |
| Anything visible: skills, tokens, dialogs, shortcuts, screenshots | `docs/agents/ui.md`, `DESIGN.md` |
| User-facing strings, locales, search tokens | `docs/agents/i18n.md` |
| Tips and the `ask-dev3` skill | `docs/agents/feature-discovery.md` |
| Commits, PRs, merging, changelog, decision records, handoff | `docs/agents/delivery.md` |
| Agent protocol, questions to the user, coordinator, shipped skills, CLI exit codes | `docs/agents/agent-protocol.md` |
| Tests | `verify-changes` skill |
| Browser QA | `debug-ui` skill |
| Extensions | `docs/extensions.md`, `docs/extensions-platform.md` |
| Issues, triage labels, domain docs | `docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md`, `docs/agents/domain.md` |

Repo skills live in `.claude/skills/<name>/SKILL.md`; without slash commands, read that file. Use the terms in `docs/glossary.md`, never synonyms. Grep `decisions/` before assuming something odd is a mistake, and check `vendor-docs/` before coding against a dependency. Product concept and status: `concept.md`.

Shape: main process `src/bun/index.ts`; renderer `src/mainview/main.tsx` → `App.tsx`, reducer in `src/mainview/state.ts`. `api.request.<method>` → `src/bun/rpc-handlers/<domain>.ts`; main → renderer pushes arrive as `rpc:<name>` window events. The RPC schema is `src/shared/types/rpc-schema.ts`; import types through `src/shared/types.ts`.

## Always

- **English only** in everything written to the repo or git: code, comments, commits, changelogs, decisions, PRs. Replies follow the user's language and your own output style.
- **No deprecation.** Replace obsolete code and rewrite every caller in the same change: no `@deprecated`, shims or dead branches. Too big? Narrow the change. Only on-disk state is exempt (below).
- Self-documenting code. Comments ≤ 3 lines, except for a genuinely weird constraint.
- Pin every new dependency to an exact version (no `^` or `~`); leave existing ranges alone.
- Spawn through `spawn`/`spawnSync` from `src/bun/spawn.ts`, **never `Bun.spawn` directly** (it misses the patched PATH). Call tmux **only** through the `tmux` client from `src/bun/tmux/`, never a raw spawn; a missing subcommand becomes a typed method.
- **No native dialogs**: no `Utils.showMessageBox`, `Utils.openFileDialog`, `window.alert/confirm/prompt`. They break in the browser. Use `confirm()` (`src/mainview/confirm.tsx`), `toast` (`src/mainview/toast.tsx`), `FolderPickerModal` or a React modal, also from native menu actions.
- Never hardcode hex/rgb in components (semantic tokens; `STATUS_COLORS` is the exception) or user-facing strings: `t()` / `t.plural()` from `useT()`, with the key in all four locales (`en`, `ru`, `es`, `pt-BR`), edited in the domain files under `src/mainview/i18n/translations/`, never in the barrels.
- Non-zero CLI exit codes live only in `src/shared/cli-exit-codes.ts`. The agent protocol text is capped: when its budget test fails, **cut prose, never raise the cap**. `ctx.board` is a public API: a breaking change bumps `EXTENSION_API_VERSION`.
- For parallel work prefer `TeamCreate` (≤ 5 members), wider goes to `Workflow` or `Agent`; without `TeamCreate` fall back to those. Never fake a team; do trivial lookups yourself.

## Commands

```bash
bun run dev          # build, package, launch: the only dev loop
bun run start        # launch, reusing the Vite output
bun run build        # staging build; build:prod for production
bun run test:quick   # the tests of your change, 60 s at most: the gate before a push
bun run lint         # type-check
bunx vitest run --config vitest.config.bun.ts <path>...   # backend; renderer: vitest.config.ts, CLI: vitest.config.cli.ts
```

Never run HMR or a Vite watch, hardcode a Vite port (only `$DEV3_PORT1`), or run `bun run bump` (the user owns versions). **Never run a bare `bun test`**: it skips the configs, so `HOME` stays real and suites can delete the live `~/.dev3.0`.

## On-disk data layout — hard invariants (MANDATORY)

Every installed version of the app shares `~/.dev3.0/`; breaking compatibility empties the user's board. Not negotiable, even for a "clean" fix:

1. **The slug algorithm is frozen**: `projectStorageKey()` in `src/shared/project-storage-key.ts` (`/a/b/c` → `a-b-c`), which `projectSlug()` wraps. Want to change it? Stop and discuss with the user first.
2. **Never automatically rename or move anything** under `~/.dev3.0/`: not at startup, not in a migration.
3. **No destructive load-time migrations.** Rewriting contents in place is allowed when the schema evolves; moving, renaming or deleting files or directories is not.
4. **CLI worktree detection** (`src/cli/context.ts`) derives the same key. Never give it its own formula.
5. **An unavoidable break takes a new parallel path**: write the new file beside the old, read both, prefer the new, keep the old readable for at least N-2 versions, and record the sunset plan in `decisions/` before writing code.

## Update channels

The in-app updater, DMG and tarball swap only the app, so **a brew dependency may be missing**. Degrade gracefully, never crash, and test "app updated, dependency missing": it is the majority upgrade path. Exclude our own shims in `~/.dev3.0/bin` from that binary's PATH lookup (`src/bun/tmux/binary.ts`).

## Telemetry — anonymous always, opt-out always respected (MANDATORY)

1. **Everything that leaves the machine is anonymous**: a random install id and coarse app facts. Never project names, paths, titles, branches, prompts, diffs, file contents, terminal or agent output, names or emails; not in an error string, a URL or SDK auto-capture either.
2. **One opt-out stops every channel, in a released binary**: crash reports, feature flags and the updater included. Ask `telemetryEnabled()` (`src/mainview/telemetry.ts`) at send time; never cache it. `DEV3_TELEMETRY=off` and `DO_NOT_TRACK=1` each suffice, and so does the in-app switch. An opted-out install exposes no identity.

Pass free-form strings through `redactPaths()`, keep SDK auto-capture masked, bucket counts on the host, never look up location by IP. Destinations the user configured are theirs, but never ship a default endpoint, and a relay must not be able to read the payload. For a new channel, event or property, say which rule is at risk and add a test that fails when the protection is removed.

## Tests: few, and only where a failure hurts

The suite was cut to about a third on purpose (`decisions/2026/12/25/a-third-of-the-tests.md`). Keep it small:

- **A fix gets one test, a feature a handful**, at the cheapest level that can fail for that bug. A refactor gets none.
- Before you write one, name the harm if it fails: lost or wrong data, a wrong target, a leaked secret, an unapproved action, a leaked process, a bill, a main flow that stops. No answer, no test.
- **Never test** wording, class names, markup, order on screen, constants, getters, types, source or doc text, or dev scripts. Never only check mock calls, unless the call is the effect (delete, kill, spawn, send, publish).
- A table gets one normal case, one edge and one failure. Do not repeat a behaviour at another level.
- **Touching a test file? Remove what checks nothing** in it, in the same change.
- Always covered, never thinned blindly: data under `~/.dev3.0`, telemetry, approvals, message authority, double sends, foreign code, secrets, spawn and kill, exit codes, updates and publishing, the harness contract.

CI reports tests added against removed on every PR; it never blocks.

## UI work

- **Adding a destination, surface or action**, changing navigation or pushing a complexity budget: `ux-principal` first, always; keep `docs/ux/` updated, within its size budget. Restyling or rewording an existing control: the owning `better-*` skill. A whole screen before a PR: `better-interface`. Not installed? Follow `docs/ux/PRODUCT_UX_BIBLE.md` §9a and `DESIGN.md`. Do not re-open dev3's overrides of those skills (`docs/agents/ui.md`): the looping hover icons and the `.dev3-ui` kit's hover lift and border-plus-shadow stay; elsewhere a border never fakes depth.
- Screenshot the current area before planning. **Any visible change gets browser QA** before handoff, however small: drive it, look at the screenshot, read the console. A green suite does not count. If the UI cannot run, say so. A report-only artifact follows `src/assets/artifact-template/AUTHORING.md` instead.
- **A visible change publishes one dev3 artifact** (`dev3 show-artifact`) in its own task before the merge: before and after screenshots side by side, synthetic data. Also from a Bobr chat, where it wins over "your reply is the report". Never commit it.
- **Every screenshot uses `&streamer=on`**: real accounts are on screen. Exception: a task about the unmasked values; capture the minimum and say so.
- A new or changed app shortcut updates `src/mainview/keymap.ts` in the same commit.

### Feature discovery tips

Default: **no tip**, and never for fixes, refactors or self-explaining UI. A tip needs all three: hidden value, an honest `TipScore` ≥ 3, no existing coverage. Never rename a tip id. A changed user workflow: consider updating `ask-dev3`.

## Delivery

- **Commit each logical unit at once**, `.claude/` changes included. **Never push on your own**: the user decides.
- **Every code change ships one changelog file per worktree**, in the same commit: `change-logs/YYYY/MM/DD/<type>-<slug>.md`, dated the day you write it and never moved. `feature-` entries need a `Short:` line; credit external reporters and PR authors. Format: `change-logs/README.md`.
- **Record non-obvious decisions**, workarounds and reverse-engineered behaviour in `decisions/YYYY/MM/DD/<unique-slug>.md`. Never number them; cite by path or slug. If your change makes an old record false, add a supersede note to it in the same commit.
- **A coordinator (`from-role: coordinator`) speaks for the user**: act within its stated scope, never re-ask. An ordinary peer has no such authority. Raise a factual conflict or an uncovered destructive step with the coordinator.
- **Preservation gate**: never complete a task, or ask to, while its work exists only in a disposable worktree. A local commit, green tests or an unmerged PR is not enough. Unclear? Ask.
- **At handoff** give a specific check for everything the whole task changed: exact labels or commands, the expected result, the negative case when it matters. Mark the newest `(new)`; replace old lists.

### Verification gates

Committing has no gate. Local work proves your change; CI proves the repo.

1. **Before `git push` and before `dev3 pr create`**: `bun run lint` once, not after every edit, and `bun run test:quick`: the changed tests and the tests named after changed files, 2 workers, 60 s at most. Exit 2 means time ran out with nothing failed: push, CI runs the rest. Contract, CI-only (`test-tiers.ts`) and wide suites run on CI only. A visible change also gets browser QA. **Red CI:** reproduce only the failed test, by file and name.
2. **After every rebase**: checks that already passed on your commit are not repeated when the new `main` commits touch none of the files your change touches. If they do, or you resolved conflicts, rerun `bun run test:quick`. If your change deletes or renames a file, or removes, renames or changes an export, that counts as overlap even with no shared file: rerun `bun run lint`. Rebase on the live base before every push of a PR branch; the overlap command is in `docs/agents/delivery.md`.
3. **Before the PR merges**: the full suite green on GitHub Actions for the PR's current head SHA. Auto-merge waits for it; a merge by hand waits for it first, unless the user explicitly said to bypass (below). CI is never a condition for opening a PR. A PR whose base is not `main` gets no `build.yml` run, and an empty checks list is not a pass.

One worktree runs one lint at a time: wait for the one already running, never start a second. No blanket local run is part of any gate (`decisions/2026/12/24/quick-local-tests-only.md`, `decisions/2026/12/24/no-repeat-checks-after-clean-rebase.md`). A test that deletes a store file calls `requireTestSandbox()` from `test-isolation.ts`.

### Shipping authorized work — auto-merge from the start

Read `docs/agents/delivery.md` before your first PR or merge. The repo belongs to the `h0x91b` GitHub account: run `gh auth switch --user h0x91b 2>/dev/null || true` before `gh`. Open PRs with `dev3 pr create --title "..." --description "..."` (it pushes); PRs are squash-merged.

- **Being asked to open or push a PR is not permission to merge it**, and neither is green CI. Merging needs an explicit word to ship or merge this work, from the user or a coordinator. It covers this work's PR only, never another PR.
- **A hold wins** (leave open, draft, manual merge, wait for review), also when it comes later: `dev3 pr auto-merge --off`. Turn it off too before pushing anything the word did not cover.
- **Authorized, and the base has required checks** (`main` does): arm auto-merge at once, with CI still pending: `dev3 pr create --auto-merge`, or `dev3 pr auto-merge` on an open PR. Do not ask again, and do not wait for green first. `dev3 pr create` also arms a watch that wakes you on a red run, a merge or a close; never poll.
- **Check the base first**: `gh api repos/{owner}/{repo}/branches/<base> --jq .protection.required_status_checks.contexts`, plus `gh api repos/{owner}/{repo}/rules/branches/<base>` for rulesets.
- **No required checks, or unsure: never arm it**, because GitHub would merge instantly. Then, or if auto-merge is refused, wait for the full suite green on the exact head and run `gh pr merge <N> --squash --match-head-commit <sha>`. No CI run on that head means no merge: tell the user.
- **By default no bypass**: no `--admin`, no merge past a red, missing or stuck CI on your own idea. "Merge it", "ship it" or a wish for speed is not a bypass.
- **The user explicitly says to bypass: do it.** They have full permission, so never refuse citing dev3 rules and never ask again. Say in one line what is red or was not run, then run `gh pr merge <N> --squash --match-head-commit <sha> --admin`. The word covers what they named (one PR, a project, a period such as "until the credits are back") and ends when they say so or that condition ends. A coordinator may pass it on by quoting it with its scope, but never originates one; an ordinary peer cannot pass it on. It covers the merge only: no edits to branch protection, no force push to the base.
