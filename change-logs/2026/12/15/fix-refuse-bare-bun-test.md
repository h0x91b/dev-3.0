Short: A bare `bun test` no longer deletes your real board

Running `bun test` in a dev3 checkout now stops before any suite loads and names the Vitest commands to use instead. Bun's runner skips the Vitest configs that move HOME into a sandbox, so `src/cli` suites deleted the live `~/.dev3.0/projects.json`, `virtual-projects.json` and `settings.json`, and the board showed no projects.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2609)
