# Root `AGENTS.md` holds always-on rules and routes to area guides

## Context

Every agent in this repo loads root `AGENTS.md` in full on every session. It had grown to about 14,800
tokens (cl100k), most of it needed only for one area: adding a locale, scoring a tip, GA4 page paths.
The maintainer approved a 3,000-4,000 token root with the details moved to docs.

## Investigation

- Several facts had drifted unnoticed in the long file: the RPC timeout (it said two minutes, the code
  has six), the schema's file, the home of the tmux shim code, the CLI's supposedly inline slug formula,
  a `useConfirm` hook that does not exist, and a macOS tmux keg the cask no longer installs.
- About ten code comments cite "on-disk rule 2", "rule 5" or "invariant 4", and `README.md` links two
  headings, so numbers and headings are an interface.
- `src/bun/__tests__/documentation-paths.test.ts` already checks every file path in `AGENTS.md` and
  in all of `docs/agents/`.

## Decision

- **Root keeps** what is dangerous to learn late: on-disk rules 1-5, telemetry's two rules, the merge and
  push permission rules, the verification gates, the preservation gate, the bans (native dialogs, raw
  spawns, bare `bun test`, HMR), plus commands and a routing table.
- **`docs/agents/*.md` owns** procedures, tables and reasons: `architecture`, `data-and-updates`,
  `telemetry`, `ui`, `i18n`, `feature-discovery`, `agent-protocol`, `delivery`. Tests and browser QA stay
  in the existing `verify-changes` and `debug-ui` skills.
- **New detail goes to a guide.** A line enters root only if breaking it is costly and the agent would
  not think to open the guide first.
- Headings and rule numbers that code or docs cite stay as they were.

## Risks

- An agent may skip a guide. Root states the binding constraint for each area, so what is lost is the
  procedure, not the ban. How often agents open the guides has not been measured.
- Root and guides overlap on the key constraints and can drift; a rule change must touch both.
- No test holds the size. Growth is caught in review only.

## Alternatives considered

- **Nested `AGENTS.md` per directory.** Loading differs between harnesses, and most areas span
  `src/bun`, `src/shared` and `src/mainview`.
- **`@` imports.** Claude Code expands them at launch, which saves nothing.
- **One skill per area.** Skills load by description match and not every harness has them; a plain path works everywhere.
