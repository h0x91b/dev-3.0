# A mirror that outlived its bundle is stale, and the warning is a header pill

> Superseded in part on 2026-12-18 by `decisions/2026/12/18/tmux-server-runs-from-a-cdhash-keyed-clone.md`: new servers run
> from a build-keyed clone, whose single link is its normal state, so `orphaned` applies only to legacy inode-named mirrors.

> Superseded in part on 2026-12-18 by `decisions/2026/12/18/restart-terminals-only-on-tmux-version-change.md`: the pill no longer reads the server's file.
> An orphaned mirror, a deleted file and another copy's tmux raise nothing; only a tmux version change does.

Superseded in part on 2026-12-18 by `decisions/2026/12/18/tmux-restart-restores-live-sessions.md`: the pill is icon-only at every width, and a restart resumes the agents it ends.

## Context

On 2026-12-02, 12-08 and 12-10 the user's Macs lost `~/Documents` in every task terminal after
an in-app update, and once after a same-version reinstall: the launchd tmux server kept running
from its `tmux-host/<inode>` mirror (`decisions/2026/11/24/tmux-server-runs-from-a-hardlink-mirror.md`),
tccd stopped crediting it, and `git` failed in the panes. A fresh server from the new bundle had
access again. `staleServerBinary` returned null for any mirror, and the only warning was a toast
shown once at renderer mount, which remote and mobile tabs that stay open for days never re-ran.

## Investigation

On a third Mac on 2026-12-11 the server ran `tmux-host/234309737/…/tmux` (`lsof -Fikn` → `k1`)
while `/Applications/dev-3.0.app`'s tmux was inode 241488401, and the app reported nothing. The
link count separates the two mirror states: a mirror of the installed bundle shares its file with
the bundle (`k2`), and one left behind by a replaced bundle is the file's last link (`k1`).

## Decision

`serverMirror` (`src/shared/tmux-server-executable.ts`) finds the mirror and marks it `orphaned`
at one link; `staleServerBinary` (`src/bun/tmux/launchd-server.ts`) reports that as `deleted`, and
`dev3 doctor`'s `tmux server` line warns with the restart hints. The mount-time toasts in
`App.tsx` are gone. `TmuxServerPill` sits in `GlobalHeader` at every width (icon-only on narrow
or compact), re-reads `getTmuxServerNotice` every 5 minutes, after an RPC reconnect and after a
restart, and opens the existing restart confirm with the reason on top. A legacy non-launchd
server gets the same pill: its fix is the same restart. `elsewhere` now gets a persistent pill
instead of a 15 s toast: a pill covers nothing, and with mirrors it fires only when another
copy's server runs un-mirrored. The restart stays a user click.

## Risks

- A reading runs four `spawnSync` probes on the main thread (two tmux `display-message`,
  `launchctl print`, `lsof -p`; 3 s timeout each). `src/bun/tmux-server-notice.ts` caches it for
  60 s across every tab and logs only on a change; a restart drops the cache, hidden tabs skip ticks.
- Stopping the default server forgets a recorded version mismatch (`stopServer`), or an
  `incompatible` pill would survive its own restart.
- Two copies installed side by side that mirror the same inode read as `k2` and stay quiet,
  which is right while both bundles exist.
- The mirror no longer earns its keep for TCC; whether to drop it is left open.

## Alternatives considered

- **Compare the server inode with the bundle's**: also flags another live copy's mirror; the dev
  build shares the `dev3` socket, so its maintainer would see a pill all day.
- **Re-run the toast on a timer**: a toast is an event; this is a state, and timed toasts stack.
- **A `StatusDock` pill**: remote-only today, absent on the desktop where the server runs.
- **Restart automatically**: kills live agent sessions.
