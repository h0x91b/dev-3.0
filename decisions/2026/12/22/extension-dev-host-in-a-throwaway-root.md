# `dev3 extension dev`: a separate host in a throwaway root, not a dev mode of the user's app

## Context

An agent could write an extension but not run it: installing and trusting are a desktop click, and the skill taught a
workaround (forging a trust record inside a scoped QA home) that needed a dev3 clone. `docs/extensions-platform.md`
planned `dev <path>` as a link into the user's own dev3 after one approval.

## Decision

- `dev3 extension dev <path>` (`src/cli/commands/extension.ts`) starts the same binary again with a hidden verb, inside a
  fresh temporary root that holds its own `HOME`, `DEV3_HOME`, logs and sockets (`src/bun/extension-dev/scope.ts`). The
  environment is an allowlist, telemetry is off, and `assertExtensionDevScope` refuses to run if any of those paths lies
  outside the root. Trust is recorded there and only there, so the consent gate of the real store has no exception.
- That process serves dev3's shipped UI through the existing remote-access server on 127.0.0.1, with a synthetic board
  (`fixture.ts`) and one canned dev3 conversation (`conversation.ts`). `rpc-policy.ts` is an allowlist: a method added to
  dev3 later is refused until someone lists it.
- Each version of the folder gets exactly one outcome (`reload-tracker.ts`). It is decided from what the page reports about
  that code hash, never from "no error seen": `ok` needs the declared board view to have been drawn.
- `dev3 extension status` asks the running app the same question about installed extensions. Runs are kept in memory per
  code hash (`src/bun/extension-runs.ts`), so a window still running yesterday's code neither vouches for nor blames today's.
- Every run is served from its own name, `http://ext-<random>.localhost:<port>` (`extensionDevOrigin`). Cookies ignore ports, so
  on `127.0.0.1` the page replaced the session cookie of the user's own `dev3 remote`, a second run signed the first out, and
  extension code could read cookies of other local servers. Seen in headless Chromium and WebKit, gone in both with the name.
- The host exits when its stdin closes, so killing the command in any way, SIGKILL included, leaves no process and no root.

A crash of the first render used to be erased: a view on screen renders inside `register()`, before Cordis calls the plugin
active, so "it runs" (which clears the last failure) reached bun after the crash. `reportExtensionFailure` in
`src/mainview/plugins/runtime.ts` now sends "it runs" first.

## Risks

- It is not a sandbox for the page's JavaScript. That code cannot reach dev3's data, files or processes, but it can use the network
  like any web page. A content policy that blocks requests would break honest extensions and still not make the code safe to install.
- The name relies on the browser or the system resolving `*.localhost` to loopback. Chromium and Firefox do it themselves; WebKit
  asks the system, which was checked on macOS 26 only.
- The page needs a browser the author opens. Without one the command prints `waiting` and gives no outcome.
- `agent.js` is not run: it needs a model, an account and a turn, all of which the root deliberately lacks.
- Errors inside an extension's own event handlers, timers and promises reach neither React nor Cordis and are not reported.
- The allowlist and the canned answers follow dev3's boot requests by hand; a missed one shows as a console line in the page.

## Alternatives considered

- **Link a folder into the user's dev3 in a dev mode.** Real data and real sessions, but unreviewed code would run with
  full rights beside them on every save, and consent bound to a hash would need an exception.
- **Keep the scoped QA recipe.** Works only in a dev3 clone and teaches agents to forge trust records.
- **Keep `127.0.0.1` and rename the session cookie.** Saves the user's session, but extension code still reads other local cookies.
- **Bundle a headless browser.** Would close the "needs a browser" gap for a large dependency most agents already have.
