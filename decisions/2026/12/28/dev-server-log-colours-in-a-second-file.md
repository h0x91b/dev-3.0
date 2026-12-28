# The colours of a dev server's log live in a second, small file

## Context

The Output tab of a dev3 Agent task shows a dev server's log live (`dev-server-log-comes-forward-by-itself.md`), without colours: the log file has its escapes stripped, because agents grep it and `dev3 dev-server logs` prints it, and a server without a terminal prints none anyway.

## Decision

- dev3's log sink (`dev3 __dev-server-log <log> [coloured-copy]`) writes a second file, `<task folder>/runs/<kind>-<name>-<hash>.colour.log`, capped at 4 MB. Only colour and text style codes (SGR) survive in it; cursor moves, window titles, hyperlinks and every other escape are dropped, as in the plain log. The panel reads this file when it exists, else the plain one: a CLI too old to write it costs the colours, not the log.
- The start script exports `FORCE_COLOR=1` and `CLICOLOR_FORCE=1` for a dev3 task's server, unless `NO_COLOR` or `FORCE_COLOR` is set by the project, the server or the caller. Level 1 means the 16 named colours, which the app's theme maps. It is set only when dev3's sink is there to strip the plain log.
- `src/mainview/task-panels/log-ink.ts` maps the 16 colours to the terminal palette of the theme and mixes black or white into any colour under 4.5:1 on its background. Links come from the text itself, never from an escape.

## Risks

- A server that also writes its own log file may put colour codes in it, because `FORCE_COLOR` reaches it too. `NO_COLOR=1` in the server's environment turns it off.
- A tool that knows neither variable stays plain.
- Scripts run from the Scripts menu are not told to print colours; those they print anyway are shown.

## Alternatives considered

- **Colours in the one log, stripped by the readers.** Agents read the file directly, so they would see the escapes.
- **A pseudo-terminal for the server.** Every tool would print colours, but also redraw the screen and wait for keys nobody can press.
