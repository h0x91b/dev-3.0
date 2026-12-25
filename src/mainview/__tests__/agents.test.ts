import { describe, it, expect, vi } from "vitest";

// Mock bun-specific modules before importing agents
vi.mock("../../bun/logger", () => ({
	createLogger: () => ({
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../../bun/paths", () => ({
	DEV3_HOME: "/tmp/test-dev3",
}));

import { mergeWithDefaults, migrateOldFormat, shellEscape, findConfig, resolveAgentCommand, buildTaskEnv } from "../../bun/agents";
import type { TemplateContext } from "../../bun/agents";
import type { CodingAgent, AgentConfiguration, Project } from "../../shared/types";
import { DEFAULT_AGENTS } from "../../shared/types";

// ---- helpers ----

function makeAgent(overrides: Partial<CodingAgent> & { id: string }): CodingAgent {
	return {
		name: "Test",
		baseCommand: "test-cmd",
		configurations: [{ id: `${overrides.id}-cfg`, name: "Default" }],
		defaultConfigId: `${overrides.id}-cfg`,
		...overrides,
	};
}

function makeCtx(overrides?: Partial<TemplateContext>): TemplateContext {
	return {
		taskTitle: "Fix bug",
		taskDescription: "Fix the login bug",
		projectName: "my-project",
		projectPath: "/home/user/project",
		worktreePath: "/tmp/wt-123",
		...overrides,
	};
}

function makeProject(overrides?: Partial<Project>): Project {
	return {
		id: "proj-1",
		name: "test-project",
		path: "/home/user/project",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: "2026-01-01",
		...overrides,
	};
}

// ---- mergeWithDefaults ----

describe("mergeWithDefaults", () => {
	it("preserves user-modified configs while appending new defaults", () => {
		// Use the current default version so overrides win (version match, not a preset bump).
		const claudeDefaultVersion = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!
			.configurations.find((c) => c.id === "claude-default")!.version;
		const stored: CodingAgent[] = [
			{
				id: "builtin-claude",
				name: "Claude",
				baseCommand: "claude",
				configurations: [
					{ id: "claude-default", name: "My Custom Name", model: "haiku", version: claudeDefaultVersion },
					{ id: "user-custom-cfg", name: "My Extra Config" },
				],
				defaultConfigId: "claude-default",
			},
		];
		const result = mergeWithDefaults(stored);
		const claude = result.find((a) => a.id === "builtin-claude")!;

		// User's modified default should be preserved
		const userDefault = claude.configurations.find((c) => c.id === "claude-default")!;
		expect(userDefault.name).toBe("My Custom Name");
		expect(userDefault.model).toBe("haiku");

		// User's custom config should be preserved
		const userCustom = claude.configurations.find((c) => c.id === "user-custom-cfg");
		expect(userCustom).toBeDefined();

		// New default configs should be appended
		const defaultClaude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;
		const expectedNew = defaultClaude.configurations.filter(
			(c) => c.id !== "claude-default",
		);
		for (const exp of expectedNew) {
			expect(claude.configurations.find((c) => c.id === exp.id)).toBeDefined();
		}
	});

	// ---- version-based preset update tests ----

	it("resets additionalArgs when stored version < default version", () => {
		const defCodex = DEFAULT_AGENTS.find((a) => a.id === "builtin-codex")!;
		const defCfg = defCodex.configurations.find((c) => c.id === "codex-default")!;

		const stored: CodingAgent[] = [
			{
				id: "builtin-codex",
				name: "Codex",
				baseCommand: "codex",
				configurations: [
					{ id: "codex-default", name: "My Codex", model: "o3", additionalArgs: ["--old-stale-flag"], version: 1 },
				],
				defaultConfigId: "codex-default",
			},
		];
		const result = mergeWithDefaults(stored);
		const codex = result.find((a) => a.id === "builtin-codex")!;
		const cfg = codex.configurations.find((c) => c.id === "codex-default")!;

		// additionalArgs and model reset to default because stored version is older
		expect(cfg.additionalArgs).toEqual(defCfg.additionalArgs);
		expect(cfg.model).toBe(defCfg.model);
		// name also reset during version bump
		expect(cfg.name).toBe(defCfg.name);
		// version bumped to default
		expect(cfg.version).toBe(defCfg.version);
	});

	it("preserves user-created (non-default) agents in their stored position", () => {
		const userAgent = makeAgent({ id: "user-aider", name: "Aider", baseCommand: "aider" });
		const stored: CodingAgent[] = [userAgent];
		const result = mergeWithDefaults(stored);

		// Stored agent keeps its position; missing defaults are appended after.
		expect(result[0].id).toBe("user-aider");
		expect(result[0].name).toBe("Aider");
		expect(result[0].isDefault).toBeUndefined();

		// All defaults are still present somewhere in the result.
		for (const def of DEFAULT_AGENTS) {
			expect(result.some((a) => a.id === def.id)).toBe(true);
		}
	});
});

// ---- migrateOldFormat ----

describe("migrateOldFormat", () => {
	it("migrates old kind-based custom agents", () => {
		const old = [
			{ id: "builtin-1", kind: "builtin", name: "Claude" },
			{ id: "custom-1", kind: "custom", name: "Aider", command: "aider" },
			{ id: "custom-2", kind: "custom", name: "MyTool", command: "my-tool" },
		];
		const result = migrateOldFormat(old);

		// Built-ins are skipped, only custom agents migrated
		expect(result.length).toBe(2);
		expect(result[0].id).toBe("custom-1");
		expect(result[0].name).toBe("Aider");
		expect(result[0].baseCommand).toBe("aider");
		expect(result[0].configurations.length).toBe(1);
		expect(result[0].configurations[0].name).toBe("Default");
		expect(result[0].defaultConfigId).toBe("custom-1-default");
	});
});

// ---- interpolateTemplate ----

// ---- shellEscape ----

describe("shellEscape", () => {
	it("handles injection attempt via single-quote breakout", () => {
		const malicious = "'; rm -rf / #";
		const escaped = shellEscape(malicious);
		// Should produce: ''\''; rm -rf / #'
		// Shell parses as: '' (empty) + \' (literal ') + '; rm -rf / #' (quoted text)
		// Result: literal string "'; rm -rf / #"
		expect(escaped).toBe("''\\''; rm -rf / #'");
	});
});

// ---- findConfig ----

describe("findConfig", () => {

	it("maps a removed preset id to its documented successor", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;
		expect(findConfig(claude, "claude-bypass-sonnet")!.id).toBe("claude-bypass-sonnet5-xhigh");
	});
});

// ---- resolveAgentCommand ----

describe("resolveAgentCommand", () => {
	const agent: CodingAgent = {
		id: "a1",
		name: "Claude",
		baseCommand: "claude",
		configurations: [],
	};
	const ctx = makeCtx();

	it("builds full command with all config fields", async () => {
		const config: AgentConfiguration = {
			id: "c1",
			name: "Full",
			model: "opus",
			permissionMode: "bypassPermissions",
			effort: "high",
			maxBudgetUsd: 10,
			additionalArgs: ["--verbose"],
			appendPrompt: "Extra: {{TASK_TITLE}}",
			baseCommandOverride: "my-claude",
		};
		const cmd = await resolveAgentCommand(agent, config, ctx);

		expect(cmd).toMatch(/^my-claude /);
		expect(cmd).toContain("--model opus");
		expect(cmd).toContain("--permission-mode bypassPermissions");
		expect(cmd).toContain("--effort high");
		expect(cmd).toContain("--max-budget-usd 10");
		expect(cmd).toContain("--verbose");
		expect(cmd).toContain("Extra: Fix bug");
	});

	// ---- special character escaping in task descriptions ----

	describe("special characters in task description", () => {
		// Non-claude agent to avoid --append-system-prompt noise in assertions
		const simpleAgent: CodingAgent = {
			id: "a2",
			name: "Bash",
			baseCommand: "bash-agent",
			configurations: [],
		};

		it("handles injection attempt via single-quote breakout", async () => {
			const c = makeCtx({ taskDescription: "'; rm -rf / #" });
			const cmd = await resolveAgentCommand(simpleAgent, undefined, c);
			expect(cmd).toBe("bash-agent -- ''\\''; rm -rf / #'");
		});
	});

	// ---- special characters in appendPrompt with template interpolation ----

	describe("special characters via appendPrompt template", () => {
		const simpleAgent: CodingAgent = {
			id: "a2",
			name: "Bash",
			baseCommand: "bash-agent",
			configurations: [],
		};

		it("escapes combined description + appendPrompt with special chars", async () => {
			const config: AgentConfiguration = {
				id: "c1",
				name: "Test",
				appendPrompt: "Title: {{TASK_TITLE}}",
			};
			const c = makeCtx({
				taskTitle: "Fix 'auth' bug",
				taskDescription: "The $user can't login",
			});
			const cmd = await resolveAgentCommand(simpleAgent, config, c);
			// Description + \n\n + interpolated appendPrompt, all shellEscape'd
			expect(cmd).toBe(
				"bash-agent -- 'The $user can'\\''t login\n\nTitle: Fix '\\''auth'\\'' bug'",
			);
		});
	});
});

// ---- isClaudeCommand ----

// ---- buildTaskEnv ----

describe("buildTaskEnv", () => {
	it("sets DEV3_* env vars", () => {
		const project = makeProject();
		const env = buildTaskEnv(project, "My Task", "task-1", "/tmp/wt");
		expect(env.DEV3_TASK_TITLE).toBe("My Task");
		expect(env.DEV3_TASK_ID).toBe("task-1");
		expect(env.DEV3_PROJECT_NAME).toBe("test-project");
		expect(env.DEV3_PROJECT_PATH).toBe("/home/user/project");
		expect(env.DEV3_WORKTREE_PATH).toBe("/tmp/wt");
	});
});

// ---- getDefaultEnvForAgent ----

