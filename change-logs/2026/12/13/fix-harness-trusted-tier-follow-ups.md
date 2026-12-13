Short: Disable stays gone once an extension is off

A dev3 task reopened after you disabled the extension that failed its turn now says the extension is off instead of offering Disable again. Toggling a board view no longer restarts the agent workers that loaded extension code, and an agent part that reaches for `import.meta.require` or `module.require` through an alias or `["require"]` is refused like a direct call.
