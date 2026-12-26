import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

const source = ts.createSourceFile("index.ts", readFileSync(new URL("../index.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);

/** Builds the actual cleanup body without booting Electrobun or its pollers; unnamed calls become spies. */
function loadGlobalQuitCleanup(overrides: Record<string, unknown>): () => void {
	const cleanup = source.statements.filter(ts.isFunctionDeclaration).find((node) => node.name?.text === "runGlobalQuitCleanup");
	expect(cleanup?.body, "runGlobalQuitCleanup moved; update this focused bootstrap test").toBeDefined();
	const names = new Set<string>(["log", "claudeSessionWatches", "codexTurnWatches", "restartGate"]);
	const visit = (node: ts.Node): void => {
		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) names.add(node.expression.text);
		ts.forEachChild(node, visit);
	};
	visit(cleanup!);
	const values = [...names].map((name) => {
		if (name in overrides) return overrides[name];
		if (name === "log") return { info: vi.fn(), warn: vi.fn() };
		if (name === "claudeSessionWatches" || name === "codexTurnWatches") return { close: vi.fn() };
		if (name === "restartGate") return { commitPaused: vi.fn() };
		return vi.fn();
	});
	const javascript = ts.transpileModule(cleanup!.getText(), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
	return new Function(...names, `${javascript}; return runGlobalQuitCleanup;`)(...values) as () => void;
}

describe("global quit proxy cleanup", () => {
	it("statically imports the synchronous kill and calls it before cleanup returns", () => {
		const imported = source.statements.filter(ts.isImportDeclaration).find((node) =>
			ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "./model-sidecar");
		expect(imported?.getText(), "index.ts must statically import killModelSidecarNow for synchronous quit cleanup")
			.toContain("killModelSidecarNow");
		const kill = vi.fn();
		const closeWatches = vi.fn();
		loadGlobalQuitCleanup({
			killModelSidecarNow: kill,
			claudeSessionWatches: { close: closeWatches },
		})();
		expect(closeWatches).toHaveBeenCalledExactlyOnceWith();
		expect(kill).toHaveBeenCalledExactlyOnceWith();
	});

	it("stops a running AWS sign-in before cleanup returns", () => {
		const imported = source.statements.filter(ts.isImportDeclaration).find((node) =>
			ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === "./rpc-handlers/harness-conversation");
		expect(imported?.getText()).toContain("closeAwsSignIns");
		const closeAwsSignIns = vi.fn();
		loadGlobalQuitCleanup({ closeAwsSignIns })();
		expect(closeAwsSignIns).toHaveBeenCalledOnce();
	});

	it("does not make app quit depend on managed OpenCode servers", () => {
		const stopSocketServer = vi.fn();
		const kill = vi.fn();
		const run = loadGlobalQuitCleanup({
			stopSocketServer,
			killModelSidecarNow: kill,
		});
		run();
		expect(stopSocketServer).toHaveBeenCalledOnce();
		expect(kill).toHaveBeenCalledOnce();
		expect(source.getText()).not.toContain("stopAllOpenCodeServers");
	});
});
