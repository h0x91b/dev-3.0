import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { codexSandboxRefusal, PASS_THROUGH_HOOKS } from "../codex-sandbox-guard";
import { CLI_EXIT_CODE_APP_NOT_RUNNING, CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED } from "../../shared/cli-exit-codes";

const SANDBOXED = { CODEX_SANDBOX: "seatbelt" };
const call = (command: string, subcommand?: string, extra: { instance?: string | null; helpFlag?: boolean } = {}) => ({
	command, subcommand, instance: extra.instance ?? null, helpFlag: extra.helpFlag ?? false,
});

describe("codexSandboxRefusal", () => {
	it.each([
		["pane", "run"],
		["agent", "spawn"],
		["dev-server", "start"],
		["stats", undefined],
		["frobnicate", undefined],
		["hook", "frobnicate"],
		["hook", undefined],
		["remote", undefined],
		["remote", "start"],
	])("refuses `%s %s` inside the Codex sandbox", (command, subcommand) => {
		const text = codexSandboxRefusal(SANDBOXED, call(command, subcommand));
		expect(text).toContain(`dev3 ${[command, subcommand].filter(Boolean).join(" ")} is not on the list of dev3 commands allowed inside the Codex sandbox`);
		expect(text).toContain("require_escalated");
	});

	it.each([
		["stats", "limits"],
		["stats", "usage"],
		["approvals", "list"],
		["task", "show"],
		["task", "move"],
		["pane", "list"],
		["current", undefined],
		["hook", "codex"],
		["hook", "claude-post-tool"],
		["hook", "agent-exited"],
		["statusline", "agy"],
	])("lets `%s %s` run inside the Codex sandbox", (command, subcommand) => {
		expect(codexSandboxRefusal(SANDBOXED, call(command, subcommand))).toBeNull();
	});

	it.each(["remote", "gui", "update"])("lets `%s --help` print its own help, but not a bare command", (command) => {
		expect(codexSandboxRefusal(SANDBOXED, call(command, undefined, { helpFlag: true }))).toBeNull();
		expect(codexSandboxRefusal(SANDBOXED, call(command))).not.toBeNull();
	});

	it("refuses every command when an instance was selected", () => {
		expect(codexSandboxRefusal(SANDBOXED, call("task", "show", { instance: "primary" }))).not.toBeNull();
		expect(codexSandboxRefusal({}, call("task", "show", { instance: "primary" }))).toBeNull();
	});

	it("names --instance, not the command, as the reason when one was given", () => {
		expect(codexSandboxRefusal(SANDBOXED, call("task", "show", { instance: "foo" }))).toContain("`--instance` always needs the user's approval inside the Codex sandbox. Nothing was run.");
	});

	it("lets every command run when CODEX_SANDBOX is unset or empty", () => {
		expect(codexSandboxRefusal({}, call("pane", "run"))).toBeNull();
		expect(codexSandboxRefusal({ CODEX_SANDBOX: "" }, call("pane", "run"))).toBeNull();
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

	it("refuses an unknown command with the shared wording", () => {
		const result = run(["frobnicate"], true);
		expect(result.status).toBe(CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED);
		expect(result.stderr).toContain("dev3 frobnicate is not on the list of dev3 commands allowed inside the Codex sandbox");
	});

	it.each([["--instance", "x", "task", "show"], ["remote", "start", "-h"]])("refuses %j", (...args) => {
		expect(run(args, true).status).toBe(CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED);
	});

	it("passes `pane run` on to the app when CODEX_SANDBOX is unset", () => {
		expect(run(["pane", "run", "echo hi"], false).status).toBe(CLI_EXIT_CODE_APP_NOT_RUNNING);
	});

	it("passes an allowlisted command on to the app", () => {
		expect(run(["stats", "limits"], true).status).toBe(CLI_EXIT_CODE_APP_NOT_RUNNING);
	});

	it.each([["pane", "run", "--help"], ["--help"], ["--version"], [], ["remote", "--help"], ["gui", "--help"], ["update", "--help"]])("keeps %j working", (...args) => {
		const result = run(args, true);
		expect(result.status, result.stderr).toBe(0);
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
