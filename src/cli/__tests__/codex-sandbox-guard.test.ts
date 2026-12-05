import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { codexSandboxRefusal } from "../codex-sandbox-guard";
import { CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED } from "../../shared/cli-exit-codes";

const SANDBOXED = { CODEX_SANDBOX: "seatbelt" };

describe("codexSandboxRefusal", () => {
	it.each([
		["pane", "run"],
		["agent", "spawn"],
		["dev-server", "start"],
		["stats", undefined],
		["frobnicate", undefined],
		["remote", undefined],
	])("refuses `%s %s` inside the Codex sandbox", (command, subcommand) => {
		const text = codexSandboxRefusal(SANDBOXED, command, subcommand);
		expect(text).toContain(`dev3 ${[command, subcommand].filter(Boolean).join(" ")} starts a process outside the Codex sandbox`);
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
		["statusline", "agy"],
	])("lets `%s %s` run inside the Codex sandbox", (command, subcommand) => {
		expect(codexSandboxRefusal(SANDBOXED, command, subcommand)).toBeNull();
	});

	it("lets every command run when CODEX_SANDBOX is unset or empty", () => {
		expect(codexSandboxRefusal({}, "pane", "run")).toBeNull();
		expect(codexSandboxRefusal({ CODEX_SANDBOX: "" }, "pane", "run")).toBeNull();
	});
});

describe("dev3 CLI inside the Codex sandbox", () => {
	const root = mkdtempSync(join(tmpdir(), "dev3-codex-guard-"));
	afterAll(() => rmSync(root, { recursive: true, force: true }));

	function run(args: string[], env: Record<string, string>) {
		return spawnSync("bun", [resolve(__dirname, "../main.ts"), ...args], {
			cwd: root, encoding: "utf8", timeout: 15_000,
			env: { ...process.env, DEV3_HOME: root, DEV3_CLI_SOCKET: join(root, "offline.sock"), DEV3_TASK_ID: "", CODEX_SANDBOX: "", ...env },
		});
	}

	it("refuses `pane run` before reaching the app", () => {
		const result = run(["pane", "run", "echo hi"], SANDBOXED);
		expect(result.status).toBe(CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED);
		expect(result.stderr).toContain("Nothing was run");
	});

	it("passes `pane run` through when CODEX_SANDBOX is unset", () => {
		const result = run(["pane", "run", "echo hi"], {});
		expect(result.status).not.toBe(CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED);
	});

	it("passes an allowlisted command on to the app", () => {
		const result = run(["stats", "limits"], SANDBOXED);
		expect(result.status).not.toBe(CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED);
	});

	it.each([["pane", "run", "--help"], ["--help"], ["--version"], []])("keeps %j working", (...args) => {
		const result = run(args, SANDBOXED);
		expect(result.status).toBe(0);
	});
});
