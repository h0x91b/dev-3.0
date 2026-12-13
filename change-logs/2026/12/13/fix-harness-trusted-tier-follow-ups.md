Short: Disable stays gone once an extension is off

A dev3 task reopened after the extension that failed its turn was disabled, removed or changed now says the extension is off instead of offering Disable again. Toggling a board view no longer restarts the agent workers that loaded extension code, and an agent part that calls `import.meta.require` or `module.require` through `?.` or `["require"]` is refused like a direct call.
