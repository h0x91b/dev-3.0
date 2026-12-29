# The harness trusted tier: pi extensions from dev3's own store

Status: **Accepted on 2026-12-13.** The user's rulings on the H5 design note, relayed by coordinator task seq:2526. H5b
built it in two slices: the store, install and consent (H5b-1), then turn wiring and the UI (H5b-2).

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
  required argument and returns nothing for a foreign turn (on the host, `turnAgentExtensions` in
  `harness/trusted-tier.ts` is its one caller for turns); and the agent parts travel in a protocol field of their own
  (`HarnessTurnRequest.trustedExtensions`, apart from dev3's `extensionPaths`), which the worker drops on a
  `foreignCode` request (`verifyTrustedExtensions`, `harness/trusted-extensions.ts`), the last hop before pi. Contract
  scenario `foreign-trust` sends one anyway and asserts it never loads.
- **The verified bytes load, not a path** (H5b-2, reviews 2593 W3 and 2594 W1). dev3 writes the consented bytes to
  a content-addressed file (`<id>/<agentSha256>.js`, `consentedAgentCopy` in `extensions.ts`); the worker reads it,
  hashes it, and hands pi an inline factory (`verifiedPartFactory`) that evaluates exactly those bytes through pi's
  own jiti and `VIRTUAL_MODULES` (`jiti.evalModule`, `fsCache: false`). Importing the path instead was check-then-use
  twice over: a rewrite between the hash and the import, and jiti's transform cache under `$TMPDIR/jiti`, which jiti
  runs instead of the source whenever its marker matches, persistently and with no race. `harnessWorkerEnv` also sets
  `JITI_FS_CACHE=false`, so dev3's own `extensionPaths` never run a cache either; the contract suite asserts a
  trusted-tier turn leaves no cache entry. Load errors name the part as `<inline:dev3-extension:<id>>`.
- **The import check is a lint, not a boundary** (review 2594 W3). The part may import only node builtins and the pi
  packages dev3 bundles (`PI_EXTENSION_MODULES`, pinned to pi's `VIRTUAL_MODULES` by a test), checked statically
  (`Bun.Transpiler.scanImports`: static, `export … from`, literal or template `import()`, literal `require`) plus a
  textual refusal of `.require`, `?.require` or `["require"]` on `import.meta` / `module`, which the scan misses;
  destructuring and escaped names stay unmatched, and a comment naming a form is refused. Measured on Bun 1.3.14,
  a runtime `Bun.plugin` `onResolve` never sees a bare import from a module, so a resolver hook cannot enforce it. It
  catches an author who forgot to bundle a dependency; it does not stop one who means to load more: a computed
  `import()`, `new Function`, `createRequire` from `node:module`, `node:vm`, `node:worker_threads` and child processes
  all reach code outside the consented file, by design of "every builtin is allowed".
- **Fail closed** (superseded by `2026/12/29/a-broken-extension-is-paused.md`: the part is left out and the turn runs). An agent extension that fails to load fails the turn before the model is asked, naming it, with a
  "Disable" action; since enablement is global, Disable is global too. The host maps pi's
  `<inline:dev3-extension:<id>>: <error>` to the extension (`failedAgentExtension`), pushes pi's error raw with its id
  and name on `turn-ended` (the view words it, localized), and records the same in the turn's `run-end`
  (`extension`), so the view still offers Disable after a reopen (`failedExtensionRun`). Disable works from a remote
  session too, since switching one extension off is the safe direction, like the kill switch. A part that loads but
  throws later in a handler fails its turn as an ordinary error, without the mapping. `DEV3_EXTENSIONS=off` and the
  Settings kill switch cover both tiers.
- **A worker per (account, extension set).** `runner.ts` keys workers by the account and `extensionSet` (ids and
  hashes), so module state never crosses into a turn that did not load the same code: a foreign turn runs on the
  account's empty-set worker, which also lists models. A new set retires the account's other non-empty sets, and every
  write that can change which agent parts load (enable, consent, remove, the kill switch, a new agent pin; not a
  board-view toggle, review 2594 D2) retires every set worker
  (`retireHarnessExtensionWorkers`, review 2594 W2): a running turn finishes on the old code, then the worker stops.
- **MCP returns here.** Turns read no `mcp.json` (review 2591); MCP servers come back as a list the user consents to in
  this tier, never as an account or project file. Done in `decisions/2026/12/21/harness-mcp-servers.md`.

## Risks

- Full trust is full trust: consent is the only gate, and approvals do not contain extension code. The copy says so.
- An older dev3 version can rewrite consent for an extension it does not know has an agent part, recording no
  `agentSha256`; this version then reads it as changed and asks again (fail closed). An older version shows an
  agent-only extension as invalid, since it has no `index.js`.
- Extensions run against dev3's bundled pi; a pi bump can break one. A load error after an upgrade fails the turn with
  its name and the Disable action.
- The trusted tier does not defend against a same-user adversary: anything with the user's rights can rewrite dev3
  itself. What it does close is every path where the code that runs is not the code that was hashed: the worker runs
  the bytes it hashed, and no transform cache sits between them (review 2594 W1 found jiti's, which needed no race and
  survived restarts).
- Re-consenting an update deletes the old `<sha>.js` copies; a turn of the old set starting at that moment on another
  task fails closed with "cannot be read" (review 2594 N6). Harmless, and the next turn loads the new set.
- A retired set worker finishes the turn it is running on the code that was disabled; only then does that code stop.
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

## Carried into H5b-2 (done)

The turn wiring above (W2b, W3), the consent dialog showing the renderer's capabilities only when the extension has a
UI bundle (2593 N3), a sample `agent.js` in the docs and `examples/agent-extension` (loaded by the contract suite),
and the Settings row naming the agent part (2593 N5). Still open: the dialog showing the agent file's hash or date.
