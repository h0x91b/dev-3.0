# The launchd tmux server runs from a clone of the bundle keyed by the tmux CDHash

## Context

`decisions/2026/11/24/tmux-server-runs-from-a-hardlink-mirror.md` ran the server from a hardlink tree keyed by the tmux
inode. The in-app updater and brew both install a whole new bundle, so every update gave tmux a new inode, a new mirror
on the next start, and left the running server's mirror at one link ("orphaned"). The file the server ran changed on
every update even when the tmux in it was identical.

## Investigation

On 2026-12-18 (macOS 26.6.2), the installed bundle's tmux (sha256 `b3c9c7cb…`) and the running mirror's (`c0e87738…`)
had different bytes but the same CDHash `6487b488…`. `scripts/sign-cli-binaries.sh` re-signs tmux with
`--timestamp` on every build, and the secure timestamp lives in the CMS blob, outside the CodeDirectory. So file
hashes and the dev3 version both change on every release; the CDHash changes only with the code. In isolated launchd
servers on their own sockets: a fresh server from an APFS clone of the full bundle (new inode, never linked to
`/Applications`) got `responsible_path` = the clone, `subject=dev3.electrobun.dev` and `kTCCServiceSystemPolicyAllFiles`
`authValue=2`. A skeleton bundle (Info.plist, launcher and tmux only, broken seal) started but never answered.
tccd's logs also showed that a hardlink mirror is reported under the `/Applications` path while it shares the inode,
and under its own path once an update replaces the bundle. A clone has one path for its whole life. Bun's `cpSync`
clones the 369 MB bundle in about 65 ms (`cp -R`: 0.44 s).

## Decision

`hostBundle` (`src/bun/tmux/launchd-server.ts`) keys the host by `tmuxBuildKey` (`src/bun/tmux/code-identity.ts`), which
parses the Mach-O signature in-process: `cd-<cdhash>`, one per slice of a universal binary, or `sha-<sha256>` when
unsigned. The host is `<data root>/tmux-host/<key>/<App>.app`. Instances with the same app name and tmux build share
it (several dev builds, say), so an existing host is never deleted or rebuilt: it is reused when its tmux still has the
key, and otherwise the server runs from the bundle. A missing host is cloned with `cpSync` into a private
`.<App>.app.<pid>.<ms>.tmp` sibling and renamed onto `<App>.app` in whole, so the host's existence means complete; a
concurrent builder's rename fails with `ENOTEMPTY` and reuses the winner. That rename moves only a directory the same
call just created, never existing state. When the bundle is on another volume (a clone would be a full copy), or the
clone fails, the server runs from the bundle itself. `pruneHosts` deletes the
host dirs and legacy numeric mirrors that are older than 10 minutes, that no running tmux executes, and that are not
the current build's, in one async lsof scan, and clone temps older than 10 minutes in any host dir. A tmux whose
inode cannot be read counts as running. `serverMirror`
(`src/shared/tmux-server-executable.ts`) finds a host by its path and never calls its single link orphaned; `dev3 doctor`
reads it through that.

## Risks

- The layout is a cross-version contract and is frozen: `tmux-host/<key>/<App>.app`, built by temp-and-rename, never
  deleted while it exists unless the prune finds no tmux running from it. A later version that changes it must use a
  new parallel name.
- macOS 27 is unverified. The 11/24 record observed a fresh server from a source-less mirror keep access on 27.2.1,
  which is the clone's state. The 12/11 field losses all happened to a running server across an update, and a
  same-tmux update now leaves that server's file and path alone.
- A host keeps the bundle it was cloned from. After an update that bundle is an old version: about 370 MB stays
  pinned until tmux itself changes, and for an ad-hoc signed dev build a newer TCC grant may not match it.
- The per-folder services (Documents, Desktop without Full Disk Access) were not exercised separately.

## Alternatives considered

- **Key by the dev3 version or the file's sha256**: both change on every release, which is the bug itself.
- **Keep hardlinks, keyed by CDHash**: same disk cost, but the attribution path flips at every update.
- **tmux outside any `.app`**: tccd judges it as itself, with none of the app's grants, and the in-app updater cannot
  deliver it. A separate signed helper app would need a new grant from every user.
- **A skeleton bundle**: 1.7 MB, but its broken seal left the server hung.
