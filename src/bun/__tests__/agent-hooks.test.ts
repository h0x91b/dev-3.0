import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildClaudeHooks, buildCodexHooks, mergeClaudeHooks, writeClaudeHooks } from "../agent-hooks";
import { type MatcherGroup } from "../../shared/agent-hooks";
import { CODEX_DEV3_HOOK_COMMAND, codexPermissionWaitCommand, dev3BashPermissions, getAgentHookTargetStatus } from "../../shared/agent-hooks";
import { hookCliDialect } from "../../shared/dev3-cli-path";

const DEV3_CLI = "~/.dev3.0/bin/dev3";
/** One representative metadata rule from the injected allowlist. */
const DEV3_BASH_PERMISSION = "Bash(dev3 note *)";

const CLAUDE_CORE_EVENTS = ["UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop"] as const;

function expectOneGroupPerEvent(hooks: Record<string, MatcherGroup[]>, events: readonly string[]) {
	for (const event of events) expect(hooks[event], event).toHaveLength(1);
}

describe("buildClaudeHooks", () => {
	it("builds one atomic adapter group per event, with the observation-only events exact", () => {
		const hooks = buildClaudeHooks();
		expectOneGroupPerEvent(hooks, CLAUDE_CORE_EVENTS);

		// SessionStart only injects recent notes, on fresh conversations, and never moves status.
		expect(hooks.SessionStart).toEqual([{
			matcher: "startup|clear|compact",
			hooks: [{ type: "command", command: `${DEV3_CLI} hook claude-session-start`, timeout: 5 }],
		}]);
		expect(hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: "command", command: `${DEV3_CLI} hook claude-prompt`, timeout: 5 }] }]);
		// PostToolUse has no hook timeout of its own.
		expect(hooks.PostToolUse[0].hooks[0].timeout).toBeUndefined();
		// Idle notifications are not questions.
		expect(hooks.Notification).toEqual([{
			matcher: "permission_prompt|elicitation_dialog",
			hooks: [{ type: "command", command: `${DEV3_CLI} hook claude-pre-tool || [ $? -eq 2 ]`, timeout: 5 }],
		}]);
		expect(hooks.Stop[0].hooks[0].command, "default stop target").toContain("--stop-target review-by-user");
		expect(hooks.SessionEnd).toEqual([{
			hooks: [{ type: "command", command: `${DEV3_CLI} hook claude-turn-ended`, timeout: 5 }],
		}]);
		// StopFailure fires INSTEAD of Stop when an API error killed the turn, so
		// without it a rate-limited task stays in "Agent is Working" forever.
		expect(hooks.StopFailure).toHaveLength(1);
		expect(hooks.StopFailure[0].matcher).toBeUndefined();
		expect(hooks.StopFailure[0].hooks[0].command).toContain("hook claude-stop-failure");
		// review-by-user must not be excluded: user feedback resumes the agent.
		expect(hooks.PreToolUse[0].hooks[0].command).not.toContain("review-by-user");
		expect(hooks.UserPromptSubmit[0].hooks[0].command).not.toContain("review-by-user");
	});
});

describe("mergeClaudeHooks", () => {
	it("preserves non-hook settings and user matcher groups on events dev3 also writes", () => {
		const result = mergeClaudeHooks({
			permissions: { allow: ["Bash(*)"] },
			someKey: 42,
			hooks: {
				PostToolUse: [{ hooks: [{ type: "command", command: "echo post" }] }],
				PermissionRequest: [{ hooks: [{ type: "command", command: "echo notify" }] }],
				Stop: [{ hooks: [{ type: "command", command: "echo done" }] }],
			},
		});
		const hooks = result.hooks as Record<string, MatcherGroup[]>;

		expect(result.permissions).toEqual({ allow: ["Bash(*)"] });
		expect(result.someKey).toBe(42);
		expect(hooks.PostToolUse).toHaveLength(2);
		expect(hooks.PostToolUse[0].hooks[0].command).toBe("echo post");
		expect(hooks.PostToolUse[1].hooks[0].command).toContain("hook claude-post-tool");
		expect(hooks.PermissionRequest).toHaveLength(2);
		expect(hooks.Stop).toHaveLength(2);
		expect(hooks.Stop[0].hooks[0].command).toBe("echo done");
		expect(hooks.PreToolUse).toHaveLength(1);
	});
});

describe("buildCodexHooks", () => {
	it("every event, including the single Stop, calls one stable worktree-local handler", () => {
		const hooks = buildCodexHooks();
		for (const [event, groups] of Object.entries(hooks)) {
			for (const group of groups) {
				expect(group.hooks, event).toEqual([
					{ type: "command", command: CODEX_DEV3_HOOK_COMMAND, timeout: event === "Interrupt" || event === "SessionEnd" ? 3 : 5 },
					...(event === "PermissionRequest" ? [{ type: "command", command: codexPermissionWaitCommand(), timeout: 660 }] : []),
				]);
			}
		}
		// One Stop handler so concurrent hook execution cannot skip AI review.
		expect(hooks.Stop).toHaveLength(1);
	});
});

describe("getAgentHookTargetStatus", () => {
	// An agent that outlived a reset must never start the fresh card again, and a
	// terminal task is never reopened.
	it("never moves a To Do or terminal task, whatever the event", () => {
		const events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Stop", "SubagentStart", "SubagentStop", "Interrupt", "SessionEnd"] as const;
		for (const status of ["todo", "completed", "cancelled"] as const) {
			for (const event of events) {
				expect(getAgentHookTargetStatus(event, status, "review-by-ai"), `${event} in ${status}`).toBeNull();
				expect(getAgentHookTargetStatus(event, status, "review-by-user"), `${event} in ${status}`).toBeNull();
			}
		}
	});
});

describe("writeClaudeHooks", () => {
	let tmp: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "agent-hooks-test-"));
	});

	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	const readLocal = () => JSON.parse(readFileSync(join(tmp, ".claude", "settings.local.json"), "utf-8"));

	it("never writes the committed settings.json — hooks, permission and defaultMode go to settings.local.json", () => {
		const claudeDir = join(tmp, ".claude");
		mkdirSync(claudeDir, { recursive: true });
		const shared = JSON.stringify({ permissions: { allow: ["Read(*)"] } });
		writeFileSync(join(claudeDir, "settings.json"), shared);

		writeClaudeHooks(tmp, { permissionMode: "acceptEdits" });
		expect(readFileSync(join(claudeDir, "settings.json"), "utf-8"), "only settings file").toBe(shared);
		let local = readLocal();
		expect(local.hooks).toBeDefined();
		expect(local.permissions.defaultMode).toBe("acceptEdits");
		expect(local.permissions.allow).toContain(DEV3_BASH_PERMISSION);

		writeFileSync(join(claudeDir, "settings.local.json"), JSON.stringify({ someKey: true }));
		writeClaudeHooks(tmp);
		expect(readFileSync(join(claudeDir, "settings.json"), "utf-8"), "both files exist").toBe(shared);
		local = readLocal();
		expect(local.permissions.allow).toContain(DEV3_BASH_PERMISSION);
		expect(local.someKey).toBe(true);
		expect(local.hooks).toBeDefined();
	});
});

// ---------------------------------------------------------------------------
// Platform dialects: the POSIX strings are frozen (older dev3 builds read the
// same worktree files), Windows must be shell-free and tilde-free.
// ---------------------------------------------------------------------------

hookCliDialect({
	platform: "win32",
	execDir: "C:\\Program Files\\dev3\\bin",
	homeDir: "C:\\Users\\John Doe",
	exists: () => false,
});

hookCliDialect({
	platform: "win32",
	execDir: "C:\\dev3",
	homeDir: "C:\\Users\\dev",
	exists: () => false,
});

// A settings file is hand-edited and also rewritten by the agent itself, so any
// slot can hold a shape the merge does not expect. None of these may throw: the
// caller (applyAgentHooksToCommand) swallows the error and launches the agent
// with no hooks at all, which looks exactly like "dev3 hooks did not fire".
describe("mergeClaudeHooks with malformed settings", () => {
	const hookEvents = (result: unknown) =>
		Object.keys((result as { hooks: Record<string, unknown> }).hooks);
	const DEV3_EVENTS = [
		"SessionStart",
		"UserPromptSubmit",
		"PreToolUse",
		"PostToolUse",
		"PostToolUseFailure",
		"SubagentStop",
		"TeammateIdle",
		"PermissionRequest",
		"Notification",
		"Stop",
		"SessionEnd",
		"StopFailure",
	];

	it("installs every dev3 event whatever malformed shape the root, hooks or an event holds", () => {
		const slotCases: [string, unknown][] = [
			["hooks is an array", { hooks: [{ type: "command", command: "x" }] }],
			["hooks is a string", { hooks: "nope" }],
			["hooks is null", { hooks: null }],
			["hooks is a number", { hooks: 7 }],
			["an event holds a matcher group instead of an array", { hooks: { PreToolUse: { hooks: [] } } }],
			["an event holds a string", { hooks: { PreToolUse: "x" } }],
			["an event holds null", { hooks: { Stop: null } }],
		];
		for (const [label, existing] of slotCases) {
			expect(hookEvents(mergeClaudeHooks(existing as Record<string, unknown>)), label).toEqual(expect.arrayContaining(DEV3_EVENTS));
		}

		// Exact key lists: no numeric keys leak from a spread string or array.
		const exactCases: [string, unknown][] = [
			["hooks is a spread string", { hooks: "nope" }],
			["hooks is a spread array", { hooks: ["a", "b"] }],
			["the root is null", null],
			["the root is an array", [1, 2, 3]],
			["the root is a number", 42],
			["the root is a string", "settings"],
		];
		for (const [label, existing] of exactCases) {
			expect(hookEvents(mergeClaudeHooks(existing as unknown as Record<string, unknown>)), label).toEqual(DEV3_EVENTS);
		}
	});
});

describe("dev3BashPermissions — metadata subcommands, every spelling the agent may type", () => {
	const POSIX = { cli: "~/.dev3.0/bin/dev3", posixShell: true };
	const WINDOWS = { cli: '"C:/Users/dev/.dev3.0/bin/dev3.exe"', posixShell: false };

	// Issue #2043: any of these approved here skips the harness's own check on
	// a command the agent could not have run directly.
	it("never approves an executing command (#2043)", () => {
		const executing = [
			"dev3 pane run",
			"dev3 __pane-run",
			"dev3 dev-server start",
			"dev3 dev-server restart",
			"dev3 agent spawn",
			"dev3 automations run",
			"dev3 automations create",
			"dev3 remote",
			"dev3 local",
			"dev3 update",
			"dev3 projects clone",
			"dev3 doctor",
		];
		for (const dialect of [POSIX, WINDOWS]) {
			const rules = dev3BashPermissions(dialect);
			for (const command of executing) {
				const cli = command.replace(/^dev3/, dialect.cli);
				for (const spelled of [command, cli]) {
					expect(rules, spelled).not.toContain(`Bash(${spelled})`);
					expect(rules, spelled).not.toContain(`Bash(${spelled} *)`);
				}
			}
			expect(rules.some((rule) => rule === "Bash(dev3:*)" || rule === `Bash(${dialect.cli} *)`)).toBe(false);
		}
	});
});

describe("worktree config writes refuse to follow a symlink", () => {
	let tmp: string;
	let kit: string;
	const KIT_CONTENT = JSON.stringify({ permissions: { allow: ["Read(*)"] } });

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "dev3-hooks-symlink-"));
		kit = mkdtempSync(join(tmpdir(), "dev3-hooks-kit-"));
		writeFileSync(join(kit, "settings.json"), KIT_CONTENT);
	});

	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
		rmSync(kit, { recursive: true, force: true });
	});

	it("leaves a symlinked settings.json alone and writes settings.local.json", () => {
		mkdirSync(join(tmp, ".claude"));
		symlinkSync(join(kit, "settings.json"), join(tmp, ".claude", "settings.json"));

		const result = writeClaudeHooks(tmp, { permissionMode: "auto" });

		expect(result).toEqual({ written: true, skippedSymlink: null });
		expect(readFileSync(join(kit, "settings.json"), "utf-8")).toBe(KIT_CONTENT);
		const local = JSON.parse(readFileSync(join(tmp, ".claude", "settings.local.json"), "utf-8"));
		expect(local.permissions.allow).toContain(DEV3_BASH_PERMISSION);
	});
});

describe("writeClaudeHooks with a hostile file on disk", () => {
	let tmp: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "dev3-hooks-hostile-"));
		mkdirSync(join(tmp, ".claude"), { recursive: true });
	});

	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	const settingsPath = () => join(tmp, ".claude", "settings.local.json");
	const read = () => JSON.parse(readFileSync(settingsPath(), "utf-8"));

	it("installs hooks over invalid JSON, a non-object, or an empty file", () => {
		for (const [label, raw] of [["invalid JSON", "NOT VALID JSON{{{"], ["non-object", "[1,2,3]"], ["empty", ""]]) {
			writeFileSync(settingsPath(), raw);
			writeClaudeHooks(tmp);
			const content = read();
			expect(content.hooks?.Stop, label).toHaveLength(1);
			expect(content["0"], label).toBeUndefined();
		}
	});
});

