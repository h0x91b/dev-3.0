import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cliCommandSpecs } from "../../cli/help";
import { dev3PromptPrefixes } from "../../shared/codex-exec-policy";
import { codexDev3RulesContent, ensureCodexDev3Rules, removeCodexDev3Rules } from "../codex-rules";

const srcRoot = join(__dirname, "..", "..");

/** Codex's prefix_rule semantics: a rule matches when its tokens open argv. */
function prompts(argv: string[]): boolean {
	const [program, ...rest] = argv;
	if (program !== "dev3") return false;
	return dev3PromptPrefixes(cliCommandSpecs()).some((prefix) => prefix.every((token, i) => rest[i] === token));
}

function words(command: string): string[] {
	return command.split(" ");
}

describe("Codex dev3 execpolicy rules (#2043)", () => {
	it("asks the user before every side-effecting subcommand, however the CLI is spelled", () => {
		for (const command of [
			"dev3 pane run touch-probe",
			"dev3 dev-server start",
			"dev3 dev-server restart",
			"dev3 agent spawn --task seq:1",
			"dev3 automations run x",
			"dev3 automations create x",
			"dev3 secret run --env A -- ls",
			"dev3 __pane-run x",
			"dev3 remote",
			"dev3 update",
			"dev3 --instance primary pane run ls",
			"dev3 pane --instance primary run ls",
			"dev3 local pane run ls",
		]) {
			expect(prompts(words(command)), command).toBe(true);
		}
	});

	it("covers every top-level command main.ts dispatches", () => {
		const main = readFileSync(join(srcRoot, "cli", "main.ts"), "utf-8");
		const dispatched = new Set([
			...[...main.matchAll(/\bcase "([a-z][a-z-]*)":/g)].map((m) => m[1]),
			...[...main.matchAll(/[^b]command === "([a-z][a-z-]*)"/g)].map((m) => m[1]),
		]);
		const known = new Set(cliCommandSpecs().map((spec) => spec.name));
		const missing = [...dispatched].filter((name) => !known.has(name));
		expect(missing).toEqual([]);
	});
});

describe("ensureCodexDev3Rules", () => {
	let dir: string;
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("does not overwrite a dev3.rules that lacks dev3's header", () => {
		dir = mkdtempSync(join(tmpdir(), "codex-rules-"));
		mkdirSync(join(dir, "rules"));
		const own = "# my own rules\nprefix_rule(pattern=[\"ls\"], decision=\"allow\")\n";
		writeFileSync(join(dir, "rules", "dev3.rules"), own);

		ensureCodexDev3Rules(dir, "/Users/x");

		expect(readFileSync(join(dir, "rules", "dev3.rules"), "utf-8")).toBe(own);
	});
});

describe("removeCodexDev3Rules and syncCodexDev3Rules", () => {
	let dir: string;
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	function home(): string {
		dir = mkdtempSync(join(tmpdir(), "codex-rules-"));
		mkdirSync(join(dir, "rules"));
		return join(dir, "rules", "dev3.rules");
	}

	it("deletes dev3.rules that carries dev3's header and leaves other rule files alone", () => {
		const file = home();
		writeFileSync(file, codexDev3RulesContent("/Users/x"));
		writeFileSync(join(dir, "rules", "default.rules"), "mine\n");
		removeCodexDev3Rules(dir);
		expect(existsSync(file)).toBe(false);
		expect(readFileSync(join(dir, "rules", "default.rules"), "utf-8")).toBe("mine\n");
	});
});
