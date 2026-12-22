# Shared user profile: prototype

Roadmap goal 5: one dev3-owned profile that every agent may read, so the next agent does not re-explain what the
person already knows. Nothing in the app imports this directory, and it has no default data path.

- `profile.ts`: the rules, pure. A closed vocabulary; agents can only propose; only a human action activates a record.
- `store.ts`: one JSON file under an explicit root, locked and written atomically.
- `adapters.ts`: two synthetic agents using the Claude and Codex tool-call shapes. No real agent or model runs.
- `answer.ts`, `scenario.ts`: a fixed answer arranged by hand-written rules, and an invented story.
- `page/`: the inspection page and the before/after view. State lives in memory; the page can make no network request.

## Run it

The demo refuses to start unless every data root is an existing directory under `/tmp`:

```bash
R=$(mktemp -d /tmp/user-profile-XXXX); mkdir -p $R/{home,dev3,config,data,cache,state,claude,codex,tmp}
env -i PATH="$PATH" PROFILE_PROTOTYPE_ROOT=$R HOME=$R/home DEV3_HOME=$R/dev3 XDG_CONFIG_HOME=$R/config \
  XDG_DATA_HOME=$R/data XDG_CACHE_HOME=$R/cache XDG_STATE_HOME=$R/state CLAUDE_CONFIG_DIR=$R/claude \
  CODEX_HOME=$R/codex TMPDIR=$R/tmp bun src/bun/prototypes/user-profile/run-demo.ts
```

It writes `out/index.html`, `before.md`, `after.md` and `evidence.json`. Page parameters: `streamer=on`, `theme=light`,
`start=consent`. Tests: `bunx vitest run --config vitest.config.bun.ts src/bun/prototypes/user-profile`.

## What it does not prove

- Whether a real model follows the digest, or whether a person decides faster. Both need the experiment in the report.
- Safety against a process that writes the file directly: any agent with shell access runs as the same OS user.
- Caller identity. The demo passes it in; production has to take it from the task record behind the connection.
