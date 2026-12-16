# Extensions run with honest full trust

Status: **Accepted on 2026-12-09.** Arseny chose honest full trust on the VS Code / Obsidian model (variant H in
Alternatives; relayed by coordinator task seq:2526). This record states the decision only. The consent copy,
hash-bound trust and bun-side validation below land in later PRs.

## Context

An extension module runs in the renderer's own JS realm. `loadExtension` (`src/mainview/plugins/runtime.ts`) fetches
`getExtensionSource`, imports it as a blob module and starts it with `getAppRoot().plugin(...)`. Board views are open
to third parties today, and the platform plan opens more slots next (`docs/extensions-platform.md`, Phase 4 opening
track). The question was whether extension code should be kept away from dev3's raw powers (`api.request.*`,
`window`, `localStorage`, the DOM, other plugins' objects), or trusted openly, before any further slot opens.

**The surface is bigger than board widgets.** The end goal is dev3's own HTML agent harness: Pi as the backend, Cordis
as the frontend, behind a default-off beta setting in Settings → Advanced Experience. This extension platform becomes
that harness's frontend extension surface. Extensions will sit next to the agent conversation and may contribute
tools. Pi runs every tool without asking, by upstream design (`agent-support-matrix.md`, Permission mode row). So
anything that can steer the agent is equivalent to shell access in the task's worktree.

Threats considered:
- a **buggy** extension: it throws, loops or mutates globals;
- a **malicious** one: it wants code execution, secrets or persistence;
- a **compromised update**: a trusted extension's code is silently replaced.

## Investigation

Verified in code and vendored packages on 2026-12-09 (Electrobun 1.18.1, Cordis 4.0.0-rc.11):

- **Hiding `api` is not a boundary.** Electroview opens its RPC socket from three page globals:
  `window.__electrobunRpcSocketPort`, `__electrobunWebviewId` and `window.__electrobun_encrypt`
  (`node_modules/electrobun/dist/api/browser/index.ts`).
  - On desktop, any code in the realm can therefore open its own encrypted RPC socket to bun.
  - In remote mode, the RPC WebSocket is same-origin and authenticated by an HttpOnly `SameSite=Strict` cookie
    (`src/bun/remote-access-server.ts`). The browser attaches that cookie to any same-origin socket the page opens.
- **The RPC surface executes code by design.** `src/shared/types/rpc-schema.ts` has several hundred methods. Some of
  them run code:
  - `updateProjectSettings` (setup and dev scripts) followed by `runDevServer`;
  - `saveAgents` and `setAgentBinaryPath` (agent command lines);
  - `getPtyUrl` (a terminal anyone can type into);
  - `createAutomation` / `runAutomationNow`;
  - `sendAgentMessageNow`, `respondToAgentLaunchRequest`, `respondToSecretRequest`.

  A script body or a command line has no "valid value" bun could check.
- **bun knows the transport, not the caller.** `src/bun/rpc-origin.ts` uses `AsyncLocalStorage` to tag each call as
  desktop or remote. The D12 guards in `rpc-handlers/extensions.ts` refuse install and trust only from remote. A loaded
  extension on desktop can call `trustExtension`.
- **Trust is not bound to content.** `isTrusted` (`src/bun/extensions.ts`) compares the stored `publisher` string with
  the publisher the manifest declares for itself. If someone rewrites `~/.dev3.0/extensions/<id>/index.js`, the
  extension stays trusted.
- **Trust records are rewritten whole.** `normalizeExtensionsState` (`src/shared/extensions.ts`) rebuilds each trust
  record as `{ publisher, consentedAt }`. `updateExtensionsState` writes that object back on every install, toggle,
  kill-switch flip and uninstall. Any field a newer version adds to `extensions-state.json` is stripped the moment an
  older version on the machine touches the file.
- **Cordis `inject` is not access control.** On a missing service the context proxy builds the error but still
  resolves the property through `internal/get` (`node_modules/cordis/lib/index.js`, `ReflectService.handler`).
  `ctx.root` and plain globals stay reachable.
- **Pi extensions are already full-trust code.** dev3 loads its own extensions into pi's process
  (`agent-support-matrix.md`).

The conclusion: inside the shared realm there is no boundary to enforce, so saying "full trust" is honest, not a
concession. The only real boundary found is a separate opaque-origin realm (see "Upgrade path" below).

## Decision

**H: an extension is the user's own code.** It runs in the renderer realm with dev3's rights, and dev3 says so instead
of implying a fence it does not have.

1. **One honest consent at install.** The dialog states what full trust means. The extension can read and change every
   project, task and setting, run scripts and agent commands, and type into terminals. In the agent harness it can
   also read the conversation, send messages to the agent and press approval buttons. The dialog has no capability
   list, because a list would imply enforcement. These safeguards stay as they are:
   - desktop-only install and trust;
   - the kill switch: `DEV3_EXTENSIONS=off` and "Restart with extensions off".
2. **Trust is bound to a content hash.** At consent, dev3 records a hash of the extension's code (`index.js` and
   `dev3-extension.json`).
   - Any change asks for consent again. That includes an update from the same publisher, which today skips consent.
   - A file changed on disk outside the install flow turns the extension **Not trusted** until it is reviewed.
   - **The hashes live in a parallel file**, `~/.dev3.0/extensions-trust-hashes.json`, which older versions never read
     or rewrite (on-disk rule 5 in `AGENTS.md`). They are not a field in `extensions-state.json`, because older
     versions strip unknown fields there (Investigation).
   - **No hash means Not trusted.** An extension trusted by `extensions-state.json` but with no matching entry in the
     hash file is not trusted until the user reviews it again. Nothing adopts the current hash silently. So upgrading
     to the first version with hash binding asks once for every installed extension, and so does deleting an entry by
     hand.
   - Implemented: `extensionTrustVerdict` (`src/shared/extensions.ts`), the hash file in `src/bun/extensions.ts`,
     and the notice in `src/mainview/plugins/trust-notice.ts` (a toast; the attention dot is task-scoped and has no
     host for this).
   - **What the user sees** (the trust PR builds it). Today Not trusted is only a status on the Settings → Extensions
     row, labelled "Added outside dev3", and the extension silently stops loading. The trust PR must add three things:
     - a one-time notice (a toast) naming the affected extensions, with a link to Settings → Extensions;
     - a reason on the row that says why: "dev3 now checks extension code — review once" (first hash release),
       "Code changed since you trusted it" (hash mismatch), and "Added outside dev3" only for a folder dev3 never
       trusted;
     - re-consent through the row's existing review button (`trustExtension`), which opens the full-trust consent and
       records the new hash.
3. **B stays, as the contract shape only.** The narrow, documented `ctx.*` services and slot items are what dev3
   supports and versions under `EXTENSION_API_VERSION`. The docs call that a contract, not a boundary. Reaching past
   it (raw `api`, DOM, globals) is unsupported and may break without a version bump. New public services and slot
   items prefer data and message-shaped actions over live functions and components, so the upgrade path below stays
   cheap.
4. **bun validates value-checkable writes as its own boundary, independent of extensions.** Remote mode already makes
   the renderer an untrusted client across a network. So bun checks:
   - `externalApps` against detected apps;
   - that file writes stay inside their worktree;
   - that ids exist.

   This does not contain an extension: methods that execute code by design stay reachable. Implemented in
   `decisions/2026/12/09/bun-checks-value-checkable-writes.md`, which explains why "detected" is not checked at write.
5. **The harness.** Trusted chrome stays host-owned: tool and launch approvals, the composer's send path, secret
   prompts, and account and model pickers are never slots. Under H that rule keeps the UI legible; it does not stop an
   extension. Before third-party harness slots open, the harness beta may revisit this decision. The upgrade path is
   written down below for that. (2026-12-12: they opened under H without that revisit; see
   `decisions/2026/12/12/harness-ui-plugin-slots.md`.)

What this changes elsewhere:
- `EXTENSION_API_VERSION`, `examples/board-view-extension/` and installed extensions are unaffected. Consent copy and
  hash-bound trust are not contract changes.
- Phase 4 preconditions that assumed isolation become contract rules or bun checks:
  - `openInTargets` needs bun to validate `externalApps` writes;
  - a `taskDetailSections` section is read-only by contract, not by enforcement.

**What H does not protect against, stated plainly:**
- **Malicious extension:** H gives it full compromise. It can execute code through scripts, agent commands and the PTY.
  It can read everything RPC returns. It can persist by calling `trustExtension` or rewriting other extensions.
  In the harness it can steer the agent and approve its tools.
- **Buggy extension:** a throw is caught by the existing fallbacks, but a busy loop freezes the window and stray DOM or
  global writes can break dev3. The kill switch is the recovery.
- **Compromised update:** the hash only stops writers that do not know about dev3, such as an agent, a sync tool or an
  accidental edit changing `index.js` in place. It does not stop:
  - a dev3-aware attacker: anything that can write the extension folder runs as the same user and can rewrite the
    hash file too;
  - a malicious update installed through Settings: install takes a folder and shows the consent dialog again, and a
    re-consent the user clicks through runs the new code;
  - a trusted extension that is already loaded: it can call any RPC, `trustExtension` included;
  - an older app version on the machine: it still trusts by publisher alone, so it runs a swapped `index.js`. The newer
    version then sees the mismatch and asks again.
- **Remote mode:** a trusted extension runs in every remote browser session too, with that session's rights.

## Risks

- Consent fatigue: re-consent on every update trains users to click through.
- The harness raises the stakes: a widget that can read a conversation full of code and secrets, and press Approve, is
  a much bigger grant than a board view.
- The hash file is a second source of trust that can drift from `extensions-state.json`. The design resolves every
  drift towards Not trusted, which costs an extra consent prompt (once at the upgrade, then after any version switch
  that reinstalled an extension) but never re-trusts silently.
- An older version running on the same machine ignores hashes entirely; hash binding applies only while a version that
  has it is the one loading extensions.
- Slot items that hand over live functions or components make a later move to the realm a 2.0.0 break. Item 3's
  data-first preference is the mitigation.

## Alternatives considered

| Variant | Stops malicious? | Stops buggy? | Compromised update? | Cost and contract impact | Verdict |
|---|---|---|---|---|---|
| **H. Honest full trust + content-bound trust** | No, by stated design | No; kill switch recovers | Hash catches in-place edits by writers unaware of dev3 | Lowest; no contract change | **Chosen** |
| **C + F. Opaque-origin realm per extension + install-time capabilities, data slots first** | Yes, within grants | Globals and crashes; loops only with a Worker | Contained to its grants | High once; data slots as a minor bump, board views at 2.0.0; same in desktop and remote | **Documented upgrade path** (below) |
| **A. Validate dangerous writes in bun** | No: scripts, agent commands and PTY input have no checkable value | No | No | Low per handler, endless list | Kept as bun's own boundary (item 4), not an extension boundary |
| **B. Narrow `ctx`, no `api`** | No: globals and the cookie socket remain | Partly | No | Low | Kept as the contract shape (item 3) |
| **B'. B + delete the Electrobun globals, freeze, CSP** | No: DOM `.click()` on any dev3 button, React props on DOM nodes, the cookie socket in remote mode | Partly | No | Medium, brittle | Rejected |
| **C'. Realm, component slots first** | As C | As C | As C | Highest first step: frame UI, style kit, loss of `TaskCard`, 2.0.0 up front | Rejected in favour of data-first, should C return |
| **D. Hardened JS / SES compartments** | Only for code given no DOM | Partly | No | High; any DOM node leaks `window` | Rejected |
| **E. Native sandboxed `<electrobun-webview>`** | Weaker: raw-JS `host-message` splice into the host | Process-level | No | High; a native layer over the page; absent in remote mode | Rejected (artifact precedent) |
| **G. Curated or signed distribution** | Reduces exposure; review misses things | No | Yes, if keys are pinned | High: registry, keys, review | Possible later complement to H |
| **J. One trust tier for UI and backend extensions** | Only as strong as a Pi-side tool, which has shell | — | — | Simpler consent | Moot under H; matters if C+F returns |
| **I. Extension host process on the bun side** | No: Bun has FS and process access | Process-level | No | High; cannot render UI | Rejected |

### Upgrade path: C + F, kept for a later decision

What the recommendation was, so a later decision (most likely the harness beta, before third-party harness slots open)
can pick it up without redoing the research.

- **The realm.** Each extension runs in a hidden `srcdoc` iframe without `allow-same-origin`, so the frame gets an
  opaque origin. A CSP denies network unless granted. A Worker started inside the frame can give thread isolation. The
  frame gets no cookie, no app `localStorage`, no parent DOM and no Electrobun globals; the host bridge is the only door.
  - The repo already ships this pattern: artifacts render in a `srcdoc` iframe with `sandbox="allow-scripts
    allow-popups"` and talk over `postMessage`, identically in desktop and remote mode (`components/ArtifactFrame.tsx`,
    `decisions/2026/09/05/artifact-viewer-back-in-the-page.md`).
  - The same record rejected the native `<electrobun-webview>`.
- **One contract, two transports.**
  - Public `ctx.*` is serializable.
  - Inside the realm, an SDK keeps a mirror of pushed state, so reads stay synchronous and actions become async
    messages.
  - Built-ins use the same contract through an in-host transport.
- **By slot kind, data slots first.**
  - Data slots (descriptors the host renders) and callback slots ("invoke action X in extension Y") need no UI inside
    the realm, so they open from it first: `openInTargets` or `commands`, as a minor bump.
  - Each component slot gets its own decision when it opens: either a host-placed frame or a curated set of
    host-rendered elements in the Remote-DOM style.
  - Board views move at 2.0.0.
- **Capabilities, one consent.** The manifest declares grants such as `board:read`, `board:write` and `network`. The
  host never creates an ungranted service. Consent is asked once at install, and again only when an update asks for
  more. There is no prompt per call.
- **bun sees the principal.** Once extension calls arrive on their own channel, the `rpc-origin` seam carries an
  `extension:<id>` principal, and bun refuses execute-by-design methods for it.
- **Harness rules.**
  - Two tiers: UI extensions run in the realm, while Pi-side extensions are full trust with stronger consent.
  - Steering capabilities (`conversation:write`, `agent:send`, contributing a tool) are labelled as code execution.
  - `conversation:read` combined with `network` is flagged as an exfiltration pair.
  - Output from tools of UI extensions reaches the agent labelled as extension output.
- **Failures cross the boundary whole.** The full reason and stack reach bun from the first realm PR.
- **Open measurements, to take before committing to it:**
  - whether WKWebView on `views://` honours a `<meta>` CSP inside `srcdoc`;
  - whether an opaque-origin frame's WebSocket to the remote server carries no session cookie;
  - whether a WebKit iframe shares the page's main thread (expected: yes, hence the Worker);
  - the cost of structured-cloning a 2400-task board;
  - memory per realm against the 100-extension load budget;
  - whether ShadowRealm is shipped (from memory: not shipped, not checked).
