# The harness trusted tier: pi extensions from dev3's own store

Status: **Accepted on 2026-12-13.** The user's rulings on the H5 design note, relayed by coordinator task seq:2526. H5b
builds it in slices: the store, install and consent first, then turn wiring and the UI.

## Context

The own harness (`decisions/2026/12/09/own-harness-design.md`, D1 and D4) plans a trusted tier: pi extensions that run
inside an account's harness worker with full trust, next to dev3's built-in ones. Until review 2591 pi loaded such code
from the account dir with no consent at all. That path is now closed: a turn loads only dev3's explicit
`extensionPaths` and runs nothing named in the account dir. So the trusted tier is the one sanctioned way third-party
code reaches a turn, and it needs a source, a consent model and a kill switch.

## Investigation

- UI extensions already have the machinery: a store under `~/.dev3.0/extensions/<id>/`, desktop-only install,
  consent bound to file hashes (`extensions-trust-hashes.json`, a parallel file older versions never write), a kill
  switch (`DEV3_EXTENSIONS=off`, Settings) and a Settings → Extensions page (`src/bun/extensions.ts`,
  `src/shared/extensions.ts`).
- A pi extension is a module pi imports through jiti with a default-exported factory. It runs in the worker's realm:
  its env, the account's credentials, the network, child processes, the worktree. Module state survives across turns
  in the same worker.
- Approvals gate the model's tool calls, not extension code: a handler can spawn a process with no tool call. pi lets
  a `tool_call` handler rewrite the arguments in place; review 2590 W1 made a Run block a call rewritten after it was
  approved, on both the live and the parked path.

## Decision

- **One store, one page.** An extension's `dev3-extension.json` may name an agent part, `"agent": "agent.js"`, beside
  or instead of the UI bundle. It lives in the same `~/.dev3.0/extensions/<id>/` folder, its hash joins the consent
  record (`agentSha256`), and one Settings row shows its kind. No account-dir source, no pi package manager in the
  worker, no live repo `.pi/extensions`: "Import from repo" may come later as a copy into the store, hashed and
  consented.
- **Install is consent, once, for exactly that code.** Desktop only. The consent copy for an agent part says plainly
  that it runs inside dev3, outside any sandbox, can read the account's credentials and any file the app can, runs
  commands and uses the network without asking, and sees and steers every conversation. Any change to any file asks
  again; there is no auto-update.
- **Enabled everywhere once installed** (user ruling), with one hard exception the host enforces and no setting can
  lift: a `foreignCode` turn (a PR review, someone else's branch) gets no trusted extension.
- **Fail closed.** An agent extension that fails to load fails the turn, naming it, with a "Disable" action; since
  enablement is global, Disable is global too. `DEV3_EXTENSIONS=off` and the Settings kill switch cover both tiers.
- **A worker per (account, extension set).** The account worker is keyed by the set's hash too, so module state never
  crosses into a turn that did not load the same code. With global enablement that is usually one worker per account.
- **MCP returns here.** Turns read no `mcp.json` (review 2591); MCP servers come back as a list the user consents to in
  this tier, never as an account or project file.

## Risks

- Full trust is full trust: consent is the only gate, and approvals do not contain extension code. The copy says so.
- An older dev3 version can rewrite consent for an extension it does not know has an agent part, recording no
  `agentSha256`; this version then reads it as changed and asks again (fail closed). An older version shows an
  agent-only extension as invalid, since it has no `index.js`.
- Extensions run against dev3's bundled pi; a pi bump can break one. A load error after an upgrade fails the turn with
  its name and the Disable action.

## Alternatives considered

- **The account dir, pi-native** (`<id>/extensions`, `settings.json` packages): mixes code with credentials, has no
  consent, and is exactly the path review 2591 closed.
- **The repo's `.pi/extensions` live under project trust:** the agent can edit them in its own worktree and the next
  turn runs the edit, stepping around approvals. Rejected for live use.
- **pi's package manager in the worker:** network installs against `PI_OFFLINE`, no content binding, and pi rather
  than dev3 decides what runs.
- **Enable per project, opt-in** (the note's recommendation): the user chose global enablement for simplicity.
