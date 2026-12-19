// Preloaded by each bunfig.toml: a bare `bun test` skips the Vitest configs that sandbox
// HOME, and the suites then delete the real ~/.dev3.0 stores.
// decisions/2026/12/15/refuse-bare-bun-test.md
console.error(
	"Refusing to run: `bun test` skips the Vitest configs that sandbox HOME and the dev3 data root,\n" +
		"so the suites would read and delete the real ~/.dev3.0 stores.\n" +
		"Use `bun run test`, `bun run test:bun`, `bun run test:cli`, or `bunx vitest run --config <config> <file>`.",
);
process.exit(1);
