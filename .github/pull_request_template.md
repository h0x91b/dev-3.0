<!-- 1–3 sentences: what changes and why. Link the issue if one exists. -->

## Checklist

Full rules live in [`AGENTS.md`](https://github.com/h0x91b/dev-3.0/blob/main/AGENTS.md) and [`CONTRIBUTING.md`](https://github.com/h0x91b/dev-3.0/blob/main/CONTRIBUTING.md); this is the short list of things reviews most often bounce on. Delete the lines that do not apply.

- [ ] Changelog entry under `change-logs/YYYY/MM/DD/` dated to the day you wrote it (never moved later) (`feature-` entries need a `Short:` line)
- [ ] External authors: end the changelog entry with `Contributed by @<your-login> (h0x91b/dev-3.0#<PR>)`; add the PR number once the PR is open (CI checks it)
- [ ] Rebased on current `origin/main`
- [ ] `bun run lint` clean and the affected test suites green, siblings and related CI-only files included; repeated after a rebase only where new `main` commits overlap this change — the full suite runs here, on CI, and must be green on the final head before merging
- [ ] If this change makes an existing `decisions/` record's claims false: supersede note added, new record written
- [ ] If a surface, action, search token, or shortcut changed: the matching registries updated (`docs/ux/`, `src/mainview/keymap.ts`, the search help in `i18n/translations/*/help.ts`, `ask-dev3`, tips)
- [ ] User-facing strings go through `t()` and exist in every locale (en / ru / es / pt-BR)
- [ ] UI change: manual browser QA done; screenshots taken in streamer mode (`&streamer=on`)
- [ ] New dependency: pinned to an exact version
- [ ] PR is out of draft before requesting review
