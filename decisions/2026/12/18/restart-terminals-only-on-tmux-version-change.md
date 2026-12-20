# "Restart terminals" fires only on a tmux version change

## Context

The header pill asked the user to restart every task terminal after each Canary update, and again right
after they had restarted. The user's ruling: a restart is needed only when the tmux *version* changed,
never because the tmux *file* was replaced, deleted or got a new inode. The running server keeps its
permissions in memory; after a reboot it starts from the new file anyway.

## Investigation

This is the second time. `decisions/2026/11/12/same-path-update-keeps-tmux-tcc-access.md` (<pr:2290>) removed the
inode/link trigger once. <pr:2440> (`decisions/2026/11/24/tmux-server-runs-from-a-hardlink-mirror.md`) brought it back
as `executableDeleted` (`k0`, or another inode at the path → `deleted`), rewriting the 11/12 test instead of
failing it. <pr:2562> (`decisions/2026/12/11/stale-tmux-server-pill.md`) added "a mirror holding the file's last
link (`k1`) → `deleted`" and made the warning a pill polled every 5 minutes. Every update or fresh build
replaces the bundle, so the mirror always drops to `k1`: the pill fired on every update. Seen live on
2026-12-18: server on `tmux-host/1624175089` (`k1`), bundle tmux at a new inode, both `3.6a`, pill shown.

## Decision

`TmuxServerNotice` is `{ versionSkew }` only (`src/shared/types/environment.ts`). `TmuxClient.serverVersionSkew`
(`src/bun/tmux/client.ts`) compares the running server's `#{version}` with `tmux -V` of the binary dev3 drives it
with now (`getTmuxBinary()`), via `readTmuxServerVersion` / `tmuxVersionMismatch` (`src/bun/tmux/binary.ts`).
Either side unreadable → no pill. `staleServerBinary` and `predatesLaunchdServer` are deleted; the
`deleted`, `elsewhere` and legacy-server reasons are gone from all locales. `dev3 doctor`'s `tmux server`
line still reads the file (`src/shared/tmux-server-executable.ts`) as a diagnostic, never as a prompt.
`src/bun/tmux/__tests__/client-server-version-skew.test.ts` pins the invariant on real files: same version
with a replaced inode, an orphaned hardlink mirror or a deleted file → null; another version → skew.
**Do not add a file, inode, link-count or path trigger back to the pill.** Evidence about TCC belongs in
`dev3 doctor`, or in a new ruling from the user.

## Risks

- The 11/24 and 12/11 records report macOS 27 servers on a deleted or orphaned file losing `~/Documents`.
  If that recurs, there is no pill; `dev3 doctor` names it and a manual restart fixes it.
- A server whose version cannot be read through the current client (protocol skew) gets no pill;
  task launch keeps its own version-mismatch diagnostic (`getTmuxServerVersionMismatch`).

## Alternatives considered

- **Keep the file check as a fallback when the version is unreadable**: brings the nag back the next time
  lsof and the version probe disagree; the ruling excludes it.
- **Reuse the startup-recorded mismatch only**: misses a server another dev3 copy restarts on another version later.
- **Compare with the preferred bundled tmux instead of the selected client**: a compatible fallback client
  would keep the pill up even after a restart that starts the server from that same fallback.
