# A PR in another repo is written `owner/repo#N`, not a new `<pr:…>` form

## 1. Context

`<pr:N>` links to PR N in the repo of the project whose text carries it, and `<pr:proj/N>` to another board project's repo. A task that dispatched work to a box agent got a PR back in a repo no board project uses. Its agent wrote `<pr:<own project>/84>`, the only form the protocol taught, and the link opened PR 84 of the task's own repo: an unrelated PR.

## 2. Investigation

- The protocol said only "a PR `<pr:N>`", so an agent had no form for a repo outside the board.
- `owner/repo#N` already links everywhere `<pr:N>` does (`TaskRefText`, task-text markdown, the terminal), opens the right repo with no lookup, and hovers with PR state (`decisions/2026/12/02/github-issue-refs-in-task-text.md`). It is what agents write for GitHub anyway.
- `dev3 pr watch --pr` takes a number and polls the project's own repo. Given another repo's number it would follow the same-numbered PR here, or exit 43 if that one is closed.

## 3. Decision

- No new token. The protocol body ("Naming tasks and PRs", `src/shared/agent-skill-content.ts`), the coordinator brief (`src/shared/types/prompts.ts`) and ask-dev3 (`src/bun/agent-skills.ts`) teach `<pr:N>` for the task's own repo and `owner/repo#N` for any other.
- The protocol line for `pr watch` says `--pr` is a PR in this repo. `handlePrWatch` (`src/cli/commands/pr-watch.ts`) answers a URL or `owner/repo#N` with "a PR in another repository cannot be watched" instead of the bare "takes a number".
- The protocol body sits near its Windows cap, so the added words were paid for by cutting the message-delivery bullet's "expect a reply about 15 seconds" clause, which the "waits for ~15s of quiet" sentence before it already implies. The coordinator brief paid by rewording its `dev3 peek` line.

## 4. Risks

- An agent may still write `<pr:proj/N>` for another board project's repo. That form stays valid and resolves correctly; only a repo outside the board needs the GitHub form.
- GitHub Enterprise PRs have no host in `owner/repo#N`; a full URL remains the fallback there.
- Watching a PR in another repo is still impossible; the CLI now says so rather than following the wrong PR.

## 5. Alternatives considered

- **`<pr:org/repo#N>` or `<pr:repo/N>`**: rejected. It duplicates a grammar that already renders on every surface, adds a parser branch and a resolver path, and gives agents two ways to write one thing.
- **Teach the full GitHub URL**: rejected; it is long in overviews and subjects, and the mention form is shorter and hovers.
- **Cross-repo `pr watch`**: out of scope. Watches are keyed by PR number and polled through the project's repo; following another repo needs its own design.
