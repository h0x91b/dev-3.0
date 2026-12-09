# Isolating extensions from the raw renderer API

Status: **Proposed — pending Arseny's choice** (coordinator task seq:2526). Nothing here is approved or implemented.
The comparison behind it is summarised in the table under Alternatives; the Decision section is a recommendation only.

## Context

An extension module runs in the renderer's own JS realm: `loadExtension` (`src/mainview/plugins/runtime.ts`) fetches
`getExtensionSource`, imports it as a blob module and starts it with `getAppRoot().plugin(...)`. Board views are open
to third parties today and the platform plan opens more slots next (`docs/extensions-platform.md`, Phase 4 opening
track). Several of those preconditions ("extensions must not reach `saveGlobalSettings`", "a section must stay
read-only") cannot be met while extension code shares the realm. This record decides how an extension is kept from
dev3's raw powers before any further slot opens.

**The surface is bigger than board widgets.** Arseny's stated end goal (relayed by seq:2526 on 2026-12-09): dev3
builds its own HTML agent harness, Pi as the backend and Cordis as the frontend, and this extension platform becomes
that harness's frontend extension surface, behind a default-off beta setting (Settings → Advanced Experience).
Extensions will sit next to the agent conversation and may contribute agent tools or actions. Pi runs every tool
without asking, by upstream design (`agent-support-matrix.md`, Permission mode row), so anything that can steer the
agent is equivalent to shell access in the task's worktree.

Threats considered: a **buggy** extension (throws, loops, mutates globals), a **malicious** one (wants code
execution, secrets or persistence), and a **compromised update** (a trusted extension's code silently replaced).

## Investigation

Verified in code and vendored packages on 2026-12-09 (Electrobun 1.18.1, Cordis 4.0.0-rc.11):

- **Hiding `api` is not a boundary** (the question seq:2734 asked to verify: yes, the realm reaches the transport). Electroview opens its socket from page globals:
  `window.__electrobunRpcSocketPort`, `__electrobunWebviewId` and `window.__electrobun_encrypt`
  (`node_modules/electrobun/dist/api/browser/index.ts`). Any code in the realm can open its own encrypted RPC socket
  to bun. In remote mode the RPC WebSocket is same-origin and authenticated by an HttpOnly `SameSite=Strict` cookie
  (`src/bun/remote-access-server.ts`), which the browser attaches to any same-origin socket the page opens.
- **The RPC surface executes code by design.** 385 methods in `src/shared/types/rpc-schema.ts`, including
  `updateProjectSettings` (setup/dev scripts) then `runDevServer`, `saveAgents` and `setAgentBinaryPath` (agent
  command lines), `getPtyUrl` (a terminal you can type into), `createAutomation`/`runAutomationNow`,
  `sendAgentMessageNow`, `respondToAgentLaunchRequest`, `respondToSecretRequest`. A script body or a command line has
  no "valid value" bun could check, so validating writes one handler at a time can never be complete.
- **bun knows the transport, not the caller.** `src/bun/rpc-origin.ts` tags calls desktop vs remote via
  `AsyncLocalStorage`, and the D12 guards in `rpc-handlers/extensions.ts` refuse install/trust from remote only. A
  loaded extension on desktop can call `trustExtension` for a hand-copied folder. The same `AsyncLocalStorage` seam
  could carry a per-extension principal once extension calls arrive on their own channel.
- **Trust is not bound to content.** `isTrusted` (`src/bun/extensions.ts`) compares the stored `publisher` string with
  the manifest's self-declared one. Rewriting `~/.dev3.0/extensions/<id>/index.js` keeps it trusted.
- **Cordis `inject` is not access control.** On a missing service the context proxy builds the error and still
  resolves the property through `internal/get` (`node_modules/cordis/lib/index.js`, `ReflectService.handler`);
  `ctx.root` and plain globals stay reachable regardless.
- **Pi extensions are already full-trust code.** dev3 loads its own extensions into pi's process (the `/login` helper and
  the session-id status extension, `agent-support-matrix.md`). A backend-side extension therefore has the agent
  process's rights, whatever the renderer does.
- **The repo already ships a working realm boundary.** Artifacts render in a `srcdoc` iframe with
  `sandbox="allow-scripts allow-popups"` (no `allow-same-origin`, so an opaque origin) and talk over `postMessage`,
  identically in the desktop shell and remote mode (`components/ArtifactFrame.tsx`,
  `decisions/2026/09/05/artifact-viewer-back-in-the-page.md`). The same record removed the native
  `<electrobun-webview>` host: it is a native layer painted above the page that ignores z-index, and Electrobun 1.18.1
  splices a sandboxed child's `host-message` detail into the host page as raw JS.

Not verified, to be measured by the first implementation PR: that WKWebView on `views://` honours a `<meta>` CSP inside
a `srcdoc` frame (`connect-src 'none'`); that an opaque-origin frame's WebSocket to the remote server carries no
session cookie; whether a WebKit iframe shares the page's main thread (expected: yes, so a busy loop still freezes the
app unless the code runs in a Worker started inside the frame); the cost of structured-cloning a 2400-task board.
ShadowRealm is not shipped in WebKit or Chromium (from memory, not checked), so it is not an option today.

## Decision (proposal)

**Recommended: an opaque-origin realm per extension, behind a serializable `ctx` contract and install-time capabilities
enforced at that boundary, with bun validating dangerous writes regardless, rolled out by slot kind.** The
alternatives below are kept for the user's choice. The harness lessons from seq:2734 (FreeHand: boundaries belong to
the environment, granted once, not to per-action prompts) shaped items 2, 5 and 7.

1. **The contract shape, now.** Every public `ctx.*` service and slot item an extension can touch is serializable:
   data and message-shaped actions, no functions or live objects handed across, no host React components in props.
   Inside a realm a small SDK keeps a local mirror of pushed state, so `ctx.board.tasks()` stays a synchronous read and
   actions become async messages. Built-ins use the same contract through an in-host transport, which is what
   "built-ins on the public contract only" becomes: one contract, two transports. On its own this is a contract, not a
   boundary: the realm can reach the RPC transport (Investigation).
2. **bun validates dangerous writes under every variant.** Remote mode already makes the renderer an untrusted client
   across a network, so this is bun's own boundary, not an extension feature: `externalApps` against detected apps,
   file writes confined to their worktree, ids that must exist. Methods that execute code by design (scripts, agent
   commands, PTY input) cannot be value-checked; once extension calls arrive on their own channel, bun refuses them
   for an `extension:<id>` principal (the `rpc-origin` seam) unless a capability grants them.
3. **The realm.** An isolated extension runs in a hidden `srcdoc` iframe without `allow-same-origin`, with a CSP
   denying network unless granted, and optionally a Worker started inside it for thread isolation. It holds no cookie,
   no app `localStorage`, no parent DOM and no Electrobun globals. The host bridge is the only door.
4. **Isolation chosen per slot kind, data slots first.** Data slots (`openInTargets`, `tips`, `goToSources`, menu rows,
   `terminalTabDecorations`, metadata rows) take descriptors the host renders; callback slots (`commands`,
   `terminalLinks`, menu `onSelect`) become "invoke action X in extension Y" messages. These open to third parties only
   from the realm, and need no UI inside it. Component slots (`boardViews`, `fileViewers`, `taskDetailSections`,
   settings sections, replace slots) get a separate decision when each opens: a host-placed frame the extension draws
   into (the artifact pattern) or a curated host-rendered element set (Remote-DOM style, which can include the real
   `TaskCard`). Until then an extension that contributes any component item runs in the renderer realm as **full
   trust**, said plainly in its consent; an extension with only data and callback items runs isolated.
5. **Capabilities, one consent.** The manifest declares capabilities (`board:read`, `board:write`, `network`, …). The
   host never creates a service that was not granted; consent lists them at install and again only when an update asks
   for more. No runtime prompt per call.
6. **Harness rules on top.** (a) Two tiers: *UI extensions* follow items 3–5; *backend extensions* (Pi extensions,
   tools that run in the agent process) are full-trust code with their own stronger consent, desktop-only install, and
   no UI capability implied. (b) Capabilities that steer the agent (`conversation:write`, `agent:send`, contributing a
   tool) are labelled as code execution in consent; `conversation:read` with `network` is flagged as an exfiltration
   pair. (c) A tool from a UI extension runs in its realm with only its grants; its schema is in the manifest and its
   output reaches the agent labelled as extension output. (d) Trusted chrome stays host-owned, never a slot and never
   covered by a frame: tool and launch approvals, the composer's send path, secret prompts, account and model pickers.
7. **Failures cross the boundary whole.** Load errors, a throwing `apply()`, render crashes, guard refusals and realm
   errors reach bun with the full reason and stack from the first realm PR, and show on the extension's row; a sandbox
   that swallows errors breaks the author's and the agent's feedback loop.
8. **Trust bound to content.** Record a content hash at consent; a changed `index.js` asks again. Older app versions
   ignore the extra field; a record without one adopts the current hash on first load instead of losing trust.

Board views stay as they are (full trust, the existing "not sandboxed" consent) until their component-slot decision.
Moving them into a realm changes their contract (component props, `TaskCard`, synchronous actions), so that step ships
as `EXTENSION_API_VERSION` 2.0.0 with a migration note; installed `^1` extensions then show as incompatible and stay
off, and `examples/board-view-extension/` is rewritten in the same PR. No new slot opens to third parties outside a
realm, and no harness slot opens before the tier split and the trusted-chrome rule are in place.

## Risks

A realm per extension costs memory and startup per enabled extension; the 100-extension load budget must be re-run.
Frame-drawn UI drifts from dev3's look unless the host ships a style kit and theme channel (the artifact theme channel
is the precedent). A curated element set means every new visual need is a host change. The serializable rule makes
some APIs clumsier (no passing a component down). A same-thread iframe does not stop a busy loop without the Worker.
In the harness, a sandboxed extension can still mislead the agent through what it is allowed to write, so capability
ranking and output labelling reduce prompt-injection risk but do not remove it. If the user prefers the full-trust
model instead, everything in Phase 4's preconditions that assumes isolation has to be rewritten as consent copy. Until
the component-slot decision, board views and any extension with a component item remain full trust.

## Alternatives considered

| Variant | Stops malicious? | Stops buggy? | Compromised update? | Cost and contract impact | Verdict |
|---|---|---|---|---|---|
| **A. Validate dangerous writes in bun** | No: scripts, agent commands, PTY input have no checkable value | No | No | Low per handler, endless list | Required under every variant as bun's own boundary (item 2), but not the extension boundary |
| **B. Narrow `ctx`, no `api`** | No: globals and same-origin cookie socket remain | Partly | No | Low; a contract, not a fence | Adopt as the contract shape (item 1), not as protection |
| **B'. B + delete Electrobun globals, freeze, CSP** | No: DOM `.click()` on any dev3 button, React props on DOM nodes, cookie socket in remote mode | Partly | No | Medium, brittle | Rejected |
| **C. Opaque-origin realm (sandboxed iframe / Worker in it)** | Yes, within granted capabilities | Yes for globals and crashes; loops only with the Worker | Contained to its grants | High once; data slots first, board views 2.0.0 later; same in desktop and remote | **Recommended** (items 3–4) |
| **C'. Same realm boundary, component slots first (board views move first)** | As C | As C | As C | Highest first step: frame UI, style kit, `TaskCard` loss, 2.0.0 up front | Rejected for C's data-first order: data slots need no UI inside the realm |
| **D. Hardened JS / SES compartments in the realm** | Only for code given no DOM | Partly | No | High; any DOM node leaks `window`, so UI contributions break | Rejected |
| **E. Native sandboxed `<electrobun-webview>` per extension** | Weaker: raw-JS `host-message` splice into the host | Process-level | No | High; native layer over the page; absent in remote mode | Rejected (artifact precedent) |
| **F. Capability manifest + per-capability consent** | Only on top of C | No | Re-consent on growth | Medium | Adopt with C, one consent at install (item 5) |
| **G. Curated or signed distribution** | Reduces exposure; review misses things | No | Signatures do, if keys are pinned | High: registry, keys, review | Later complement to C |
| **H. Honest full trust (VS Code / Obsidian model) + content-bound trust** | No, by stated design | No | Hash-bound trust catches silent swaps | Lowest | Viable for board widgets; weak next to a conversation an extension could read or steer |
| **J. One trust tier for everything (UI and backend extensions alike)** | Only as strong as the weakest: a Pi-side tool has shell | — | — | Simpler consent | Rejected for the harness: tier split (item 6a) |
| **I. Extension host process on the bun side** | No: Bun has FS and process access | Process-level | No | High; cannot render UI | Rejected |
