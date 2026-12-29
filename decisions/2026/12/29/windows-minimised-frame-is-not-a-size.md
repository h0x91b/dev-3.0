# The frame of a minimised Windows window is not a size

## Context

A user started v1.69.1 on a real PC and saw nothing, with an older version too. The native log said
`Parent window has invalid client area: 144x0`, then `Failed to create container`.

Electrobun's `getFrame()` on Windows is `GetWindowRect`, which answers 160x28 at -32000,-32000 for a
minimised window. Minimising also sends `move` and `resize`, so dev3 saved that frame to
`~/.dev3.0/window-state.json` half a second later. The next start clamped it onto the screen and asked for a
160x28 window. Its frame and caption leave a client area of 144x0, the native side creates no webview,
and the process ends. Every version reads the same file, so every version failed until the file changed.

Reproduced on `windows-latest` with the published v1.69.1 zip: start, minimise, end, start again gives the
same native lines, and so does the start after that.

## Decision

On Windows only:

- A saved frame under 320x200 is ignored at start and the window opens at its default size. This heals
  files that older versions wrote. The file is rewritten by the next move or resize, never deleted.
- Such a frame is never saved; the last real one stays. A display change does not move a minimised window.
- The default size falls back to 1280x800 when Windows reports no usable primary monitor.

The packaged launch proof starts the app on a saved minimised window and fails on `Failed to create container`.

## Risks

A window a person shrank under 320x200 reopens at the default size. High scaling makes the minimised frame
larger (about 480x84 at 300%), and the height still tells it apart.

Repairing the window after it exists was rejected: the process dies inside the native call that failed, so
nothing is left to repair it. Starting `launcher.exe` minimised, from a shortcut for instance, is safe: it does not hand the flag
to the app. Only running `bun.exe main.js` minimised by hand still gives a 0x0 window.

## Alternatives

Asking `isMinimized()` instead of checking the size covers only the save, not the files already written.
