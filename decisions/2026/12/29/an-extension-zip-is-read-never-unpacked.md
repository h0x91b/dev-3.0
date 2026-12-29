# An extension zip is read in memory, never unpacked

## Context

People get an extension as a zip or have it as a folder, and wanted to drop it on Settings → Extensions. A zip from a stranger is hostile input: paths that leave the target, links, bombs, two parsers that disagree about one name. The consent rule stays: the bytes the user agreed to are the bytes installed (`decisions/2026/12/09/extensions-run-with-honest-full-trust.md`).

## Decision

- **No temporary folder.** `src/bun/extension-zip.ts` reads the archive's own list in memory and inflates only the manifest and the files it names. Nothing from a zip reaches the disk before consent, so there is nothing to clean up after a crash, and no path in it can matter. Unsafe paths, links, duplicates (also by case), passwords, split and zip64 archives still refuse the whole file: such a zip is not a plain zip of an extension.
- **Limits:** 10 MB packed, 500 entries, 50 MB unpacked by the list, 5 MB per code file. `maxOutputLength` stops a file whose list lies about its size; size and CRC are checked after.
- **One reading, one install.** `readSource` serves a folder, a zip on disk, and the content of a drop. The picker's mark, the consent dialog and `installExtension` all use it. The install reads the source again and compares its hash with the reviewed one, so a zip swapped behind the dialog is refused, and a drop needs no stored copy or token.
- **A drop travels as content.** A webview gives a dropped file's name, not its path. A dropped folder sends only the three file names dev3 knows. The dialog then names the source without a path and says it was dropped.
- **The whole page takes the drop** while Settings → Extensions is open, except when a dialog is open. In `dev3 remote` the same panel says to do it on the desktop, and the host refuses on its own.

## Risks

- An author's zip with a link, or with a readme beside the extension's folder, is refused. The message says why.
- 10 MB is below what an unusual extension with other large files could need. Zipping only its own files solves it.
- The drop was driven in headless Chromium with real files through DevTools, not in the packaged WKWebView.

## Alternatives considered

- **Unpack to a temporary folder and install from there.** Needs the same checks, plus cleanup, plus a guard for a folder that changes behind the dialog.
- **The system `unzip` or `ditto`.** They follow links or differ per OS, and Windows has neither.
- **A zip library.** A new dependency for one narrow format; `node:zlib` does the inflating.
- **Reading the path from the macOS drag pasteboard** (`drag-file-paths.ts`). One OS only, and it can be stale.
