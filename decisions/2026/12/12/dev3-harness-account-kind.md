# dev3 harness accounts: their own kind, their own root, an in-app sign-in

## Context

Until H4d the own harness ran on dev3's managed **pi** accounts (`listAgentAccounts().pi`), and signing in meant
Settings → Accounts → Pi → Add account, a terminal running pi's `/login`. The user ruled that out: nobody outside dev3
knows the harness runs on pi, so the harness gets an account category of its own, "dev3 harness", with a branded
sign-in, and a sign-in there must never touch pi (its registry, its dirs, `~/.pi`), nor pi's touch it.

## Investigation

The bundled chunk exports `ModelRuntime` (pi-coding-agent), whose `login(providerId, "oauth" | "api_key", { prompt,
notify, signal })` runs pi-ai's provider flows with no TUI: prompts are `text`/`secret`/`select`/`manual_code`, events
are `auth_url`/`device_code`/`progress`/`info`. On pi 1.7.0 OAuth exists for anthropic, openai, openai-codex,
github-copilot (plus xai, kimi, meta, openrouter); Google/Gemini is API key only. In the chunk the flows failed with
`Cannot find module …/anthropic.js` until the worker calls `registerBunOAuthFlows()` (row added to
`pi-harness-chunk-build.md`).

## Decision

- **A new parallel path**, nothing migrated: `~/.dev3.0/harness-accounts/accounts.json` plus one agent dir per account
  (`<id>/`, the worker's `PI_CODING_AGENT_DIR`) and a per-install `device-id` (OpenAI's sign-in needs one).
  `src/bun/harness/accounts.ts`. Unlike a pi account, the dir links nothing from `~/.pi/agent`: no user pi settings,
  extensions or `models.json` reach the harness. pi accounts are not imported.
- **The harness reads only this kind**: `harnessComposerAccounts`/`harnessAccount` feed `ConversationDeps`; a pi
  account id is refused.
- **Sign-in runs in a worker of its own** (`harnessSignInWorker`), never the account's turn worker, so idle and recycle
  policy never cut a sign-in short. `sign-in-runner.ts` (worker) relays prompts/events; `sign-in.ts` (host) keeps one
  session per open modal, pushes `harnessSignInChanged`, never stores an answer. A new account is registered only when
  its first sign-in succeeds; otherwise its dir is discarded on close (or after 30 minutes). Sign-out goes through
  `ModelRuntime.logout` so pi's file lock covers it.
- **Closing a session cancels its running sign-in and waits for the flow to settle (3 s cap) before terminating the
  worker.** A flow's local callback server closes in its own `finally`; a worker terminated first leaves that socket
  bound for the life of the app, and for ChatGPT it is port 1455, the Codex CLI's. The modal closes its session on
  unmount and `pagehide` too; removing an account closes the sessions on it first.
- **The registry fails closed.** Only a missing `accounts.json` is empty; one that exists but cannot be read or parsed,
  or carries another `version`, throws on every read and write, and nothing is swept, so a corrupt or newer file never
  turns into deleted credentials.
- **The subscription grid is an allowlist** (`harnessSignInChoices`); the runtime's own Radius gateway is hidden, and
  an unknown provider keeps only its API key. Provider errors pass through `signInFailure` (no "pi"; a taken callback
  port gets dev3's own copy).
- **A credential change retires the account's turn worker** (sign-out, a sign-in added): live turns finish, the next
  turn reads the new `auth.json`.
- **UI**: a "dev3 harness" block in Settings → Accounts and `HarnessSignInModal` (provider list from the runtime,
  link to open, device code, paste field), both hidden while Own harness is off; every RPC refuses then too.

## Risks

- A crash or quit mid-sign-in leaves an unregistered dir under `harness-accounts/`. It is invisible, and the next new sign-in sweeps such dirs once they are a day old (`createHarnessAccountDir`); the day is far past the 30-minute sign-in cap, so another running dev3's live sign-in is never swept.
- Provider prompt text is pi-ai's own English, shown as is.
- Codex sign-in still sends `originator=pi` (pi's default): a dev3 originator may be refused by OpenAI.
- Harness tasks whose composer chose a pi account fall back to a dev3 harness account (or none).

## Alternatives considered

- **Add `"dev3"` as an `AgentDirAccountKind`**: reuses pi's scaffolding, which links `~/.pi/agent` into each account
  and puts the kind in every terminal-agent account path; rejected as the coupling the user asked to remove.
- **Run pi's `/login` TUI in a terminal modal**: shows pi to the user and does not work in remote mode as cleanly.
- **Sign in on the main thread**: the host never imports pi (`harness-import-boundary.test.ts`).
