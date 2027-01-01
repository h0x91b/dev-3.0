# Git Bash and ripgrep travel with the Windows app

## Context

On Windows without Git the built-in agent could edit files but could not run even `echo`. System32's `bash.exe` may only be a WSL launcher with no distribution. Neither an installer prompt nor winget helps someone opening the zip offline or updating from an earlier build.

## Investigation

MinGit 2.56.1.2 contains dash, not Bash. Full PortableGit has 9,541 files and 441 MB unpacked. `scripts/windows-git.ts` stages the official launchers, MSYS runtime and command tools, Git transports and LFS without editors, SVN, Perl, GUI or Credential Manager. It drops the credential selector from the private configuration, not the user's.

## Decision

The Windows post-build hook puts pinned, SHA-256 checked tools under `Resources` before Electrobun archives the tree. The app, zip, installer and update use those same files; uninstall removes them. The release proof runs the shipped shell, creates a worktree and runs agent commands with the built-in choice, not the runner's Git.

Auto tries the configured path, PATH and conventional Git for Windows locations first. A candidate must run Git and a real Bash command. An explicit choice never falls back. The host selects the shell per command, including background calls: a pooled worker's environment can predate a preference change. Only the app process's PATH gets the Git `cmd` directory and, at the end, ripgrep. Never add MSYS `usr/bin`: it would replace Windows commands such as `find`.

## Distribution and maintenance

Git is a separate executable, not linked into dev3. `scripts/windows-git-licenses/` maps files to source packages, keeps notices with the executable and publishes corresponding source before the first binaries for a pin. Stable links to that one archive outside release retention; neither channel copies it to GitHub. Later builds check the object's metadata only. Do not delete it while binaries are available.

The Windows release maintainers own updates. Follow Git for Windows advisories, MSYS2, OpenSSH, curl, OpenSSL and ripgrep; update the pins promptly, regenerate notices and ownership with `pin.ts`, verify `bundle.ts` and rerun the package proof. Never auto-follow a latest URL.

## Risks and alternatives

Windows currently publishes full updates, not patches. Sending Git again costs bandwidth, but a separate download would break first use offline and requires a new update, rollback and removal protocol. The subset is not a full developer workstation: optional tools and credential providers may require a system installation. PowerShell would change the agent's command language and would still not provide worktrees.
