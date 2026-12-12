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
  again; there is no auto-update. Consent is bound to the code the dialog was built from (review 2593 W1): the
  inspection's or the row's `codeHash` travels with the click, and install or trust refuses a folder that hashes
  differently by then, so a UI-only dialog can never grant an agent part that appeared after it opened.
- **Enabled everywhere once installed** (user ruling), with one hard exception the host enforces and no setting can
  lift: a `foreignCode` turn (a PR review, someone else's branch) gets no trusted extension. Two checks, so one
  forgotten caller cannot undo it (review 2593 W2): `activeAgentExtensions({ foreignCode })` takes the turn's kind as a
  required argument and returns nothing for a foreign turn; and in H5b-2 the agent parts travel in a protocol field
  of their own (`trustedExtensionPaths`, apart from dev3's `extensionPaths`), which the worker drops on a
  `foreignCode` request, the last hop before pi, with a `foreign-trust` contract assertion.
- **The verified bytes load, not a path** (H5b-2, review 2593 W3). A path is check-then-use: anything that rewrites
  `agent.js` between the hash check and pi's import would run unconsented code. dev3 writes the consented bytes to a
  content-addressed file (`<id>/<agentSha256>.js`) that the worker hashes again just before importing it, and the
  import resolves only `node:` builtins and the pi packages dev3 bundles: a sibling `./lib.js` or a bare import found
  up the tree (`~/.dev3.0/node_modules`, `~/node_modules`) is refused, since the consent covers one file.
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
- jiti caches modules by path inside a worker. With content-addressed files a re-consented update is a new path, and
  a worker per extension set means an old set's module state never meets a new one; reusing one path for new content
  would serve the cached old module.
- Older versions on the same machine (both fail closed): an N-1 build's `normalizeTrustHashes` drops every hash entry
  without `mainSha256` whenever it rewrites the trust file, so an agent-only extension falls back to "review once";
  and an N-1 install of a hybrid update copies only the manifest and `index.js`, leaving the previous `agent.js` in
  the store, which "Review and trust…" here would then pin. The dialog does not yet show the agent file's hash or
  date.

## Alternatives considered

- **The account dir, pi-native** (`<id>/extensions`, `settings.json` packages): mixes code with credentials, has no
  consent, and is exactly the path review 2591 closed.
- **The repo's `.pi/extensions` live under project trust:** the agent can edit them in its own worktree and the next
  turn runs the edit, stepping around approvals. Rejected for live use.
- **pi's package manager in the worker:** network installs against `PI_OFFLINE`, no content binding, and pi rather
  than dev3 decides what runs.
- **Enable per project, opt-in** (the note's recommendation): the user chose global enablement for simplicity.

## Carried into H5b-2

The turn wiring above (W2b, W3), the consent dialog showing the renderer's capabilities only when the extension has a
UI bundle (2593 N3), a sample `agent.js` in the docs and `examples/`, and the Settings row naming the agent part
(2593 N5).
