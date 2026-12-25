import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { codexSandboxRefusal, PASS_THROUGH_HOOKS } from "../codex-sandbox-guard";
import { CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED } from "../../shared/cli-exit-codes";

const SANDBOXED = { CODEX_SANDBOX: "seatbelt" };
const call = (command: string, subcommand?: string, extra: { instance?: string | null; helpFlag?: boolean } = {}) => ({
	command, subcommand, instance: extra.instance ?? null, helpFlag: extra.helpFlag ?? false,
});

describe("codexSandboxRefusal", () => {
	it.each([
		["pane", "run"],
		["agent", "spawn"],
		["frobnicate", undefined],
		["hook", "frobnicate"],
	])("refuses `%s %s` inside the Codex sandbox", (command, subcommand) => {
		const text = codexSandboxRefusal(SANDBOXED, call(command, subcommand));
		expect(text).toContain(`dev3 ${[command, subcommand].filter(Boolean).join(" ")} is not on the list of dev3 commands allowed inside the Codex sandbox`);
		expect(text).toContain("require_escalated");
	});

	it.each([
		["approvals", "list"],
		["task", "move"],
		["current", undefined],
		["hook", "codex"],
	])("lets `%s %s` run inside the Codex sandbox", (command, subcommand) => {
		expect(codexSandboxRefusal(SANDBOXED, call(command, subcommand))).toBeNull();
	});

	it("refuses every command when an instance was selected", () => {
		expect(codexSandboxRefusal(SANDBOXED, call("task", "show", { instance: "primary" }))).not.toBeNull();
		expect(codexSandboxRefusal({}, call("task", "show", { instance: "primary" }))).toBeNull();
	});
});

describe("dev3 CLI inside the Codex sandbox", () => {
	const root = mkdtempSync(join(tmpdir(), "dev3-codex-guard-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	function run(args: string[], sandboxed: boolean) {
		const env: Record<string, string | undefined> = {
			...process.env, DEV3_HOME: root, DEV3_CLI_SOCKET: join(root, "offline.sock"), DEV3_TASK_ID: "",
		};
		if (sandboxed) env.CODEX_SANDBOX = "seatbelt";
		else delete env.CODEX_SANDBOX;
		return spawnSync("bun", [resolve(__dirname, "../main.ts"), ...args], { cwd: root, encoding: "utf8", timeout: 15_000, env });
	}

	it("refuses `pane run` before reaching the app", () => {
		const result = run(["pane", "run", "echo hi"], true);
		expect(result.status).toBe(CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED);
		expect(result.stderr).toContain("Nothing was run");
	});
});

describe("hook pass-through list", () => {
	it("names exactly the hook subcommands main.ts dispatches", () => {
		const source = readFileSync(resolve(__dirname, "../main.ts"), "utf-8");
		const dispatched = new Set<string>();
		for (const line of source.split("\n").filter((l) => l.includes('command === "hook"'))) {
			for (const match of line.matchAll(/subcommand === "([a-z-]+)"/g)) dispatched.add(match[1]);
		}
		expect([...dispatched].sort()).toEqual([...PASS_THROUGH_HOOKS].sort());
	});
});
