# Windows gets a one-file installer, and dev3 is called dev3 there

## Context

A user downloaded the stable zip, found a pile of folders, guessed `bin` and had to choose between `bun.exe` and `launcher.exe`. Three ways out were compared: a `dev3.exe` at the top of the zip, electrobun's own Setup, and an installer of ours. The user chose the installer, with the zip as the second link and the shortcut named `dev3`.

## Decision

`dev3-setup.exe` (Canary: `dev3-canary-setup.exe`) is built with Inno Setup, which GitHub's Windows image already carries, from the same launched tree as the zip: `scripts/windows-installer/`. No administrator rights. One page with an Install button, which Inno always shows, then a progress bar, then dev3 opens.

**It installs into `%LOCALAPPDATA%\dev3.electrobun.dev\<channel>\app`**, the folder the in-app updater replaces. Consequences:

- The uninstaller lives beside it, in `uninstall\`, because the updater deletes the whole `app` folder. It removes that folder by name, not by Setup's own file list.
- No version is shown in Windows' list of apps: after an in-app update it would be wrong.

**Over a running or existing dev3.** Setup asks, then ends every dev3 of its channel, also one started from an unpacked zip, because two would work on one `~/.dev3.0`. There is no way to ask dev3 from outside to quit; board files are written atomically, and a chat goes on after the start. The old folder is moved to `app-previous` first. If it cannot be moved, nothing has changed. If Setup is cancelled or fails, it comes back and dev3 opens again. A Setup older than the installed version changes nothing and opens dev3: people start the file in Downloads again to "open" an app, and that must not take an updated dev3 back. Canary builds of one release share a version, so there the Setup wins.

**Uninstalling never touches `~/.dev3.0`.** The webview's folder stays too, because it holds view settings.

**Shortcuts.** `dev3` and `dev3 Canary` replace `dev-3.0 (stable)` and `dev-3.0 (Canary)`. dev3 itself renames an old one at its start, only when the file has exactly the old name and opens a dev3 of ours. Setup writes no shortcut where an old one exists. If `dev3.lnk` belongs to something else, ours keeps the old name. dev3 also records a shortcut that Setup wrote, or its removal by the user would look like a first start and it would come back. Whoever deletes a shortcut also calls `SHChangeNotify`: otherwise Explorer goes on drawing the old icon beside the new one.

**Proof.** `scripts/verify-windows-installer.ts` installs, waits for the page in the window, runs a Setup that finds the folder in use and one that is cancelled half-way, installs over the running app, tries an old Setup, and uninstalls while dev3 runs. It runs on the exact file that is published.

## Risks

- Unsigned: SmartScreen warns once, and a browser may object to an unknown `.exe` more than to a zip.
- After an uninstall, `windows-shortcuts.json` in `~/.dev3.0` still says the shortcuts were written. Someone who then goes back to the zip gets none.
- Two copies of dev3, about 1.1 GB, are on disk while Setup runs, as during an in-app update.

## Alternatives considered

- **`dev3.exe` at the top of the zip.** It would start the old version after the first in-app update, which installs elsewhere.
- **Electrobun's Setup.** Still a zip, opens a console with debug lines, registers no uninstaller and does not start the app.
- **MSI or MSIX.** MSIX needs a certificate; MSI gives a single user nothing over this.
