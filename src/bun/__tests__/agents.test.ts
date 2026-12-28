import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveAgentCommand, ensureClaudeMcpApproved, mergeWithDefaults, applyBinaryPathOverride, migrateOldFormat, applyModelOverride, __setCodexProfileV2Override, type TemplateContext } from "../agents";
import type { AgentConfiguration, CodingAgent } from "../../shared/types";
import { DEFAULT_AGENTS } from "../../shared/types";
import { CLAUDE_SKILL_BODY } from "../../shared/agent-skill-content";
import { AGENT_PROMPTS_DIR } from "../agent-system-prompt-file";
import { setCurrentUiTheme } from "../theme-state";

const makeAgent = (overrides?: Partial<CodingAgent>): CodingAgent => ({
	id: "test-agent",
	name: "Test",
	baseCommand: "claude",
	configurations: [],
	defaultConfigId: "default",
	...overrides,
});

const makeConfig = (overrides?: Partial<AgentConfiguration>): AgentConfiguration => ({
	id: "default",
	name: "Default",
	model: "sonnet",
	...overrides,
});

const makeCtx = (overrides?: Partial<TemplateContext>): TemplateContext => ({
	taskTitle: "Fix bug",
	taskDescription: "Fix the login bug",
	projectName: "my-project",
	projectPath: "/path/to/project",
	worktreePath: "/path/to/worktree",
	...overrides,
});

beforeEach(() => {
	setCurrentUiTheme("dark");
	// Default to legacy (pre-0.131) profile semantics so codex theme tests are
	// deterministic regardless of the Codex version installed on the machine.
	__setCodexProfileV2Override(false);
});

afterEach(() => {
	__setCodexProfileV2Override(null);
});

describe("resolveAgentCommand — resume", () => {
	it("Claude: the protocol body travels as a file on POSIX too, not in argv (#1734)", async () => {
		const cmd = await resolveAgentCommand(makeAgent({ baseCommand: "claude" }), makeConfig(), makeCtx());

		expect(cmd).toContain("--append-system-prompt-file");
		expect(cmd).not.toContain("--append-system-prompt '");
		// The prose used to sit in argv, where `pkill -f` matched every agent on it.
		expect(cmd).not.toContain(CLAUDE_SKILL_BODY.slice(0, 40));
		expect(readFileSync(join(AGENT_PROMPTS_DIR, "claude.md"), "utf-8")).toBe(CLAUDE_SKILL_BODY);
	});

	it("Codex: refuses to resume without a conversation id instead of using --last (#1847)", async () => {
		await expect(resolveAgentCommand(
			makeAgent({ baseCommand: "codex" }),
			makeConfig({ model: undefined }),
			makeCtx({ taskDescription: "Some task" }),
			{ resume: true },
		)).rejects.toThrow(/never resumes Codex with --last/);
	});
});

describe("resolveAgentCommand — positional prompt separator (-- guard)", () => {
	// Regression: GitHub #570. Task descriptions starting with "---" (markdown
	// frontmatter, horizontal rules) were treated as long options by the
	// agent CLI (commander/clap/yargs) and the agent process exited immediately
	// with "error: unknown option '---…'". A literal "--" before the positional
	// prompt terminates option parsing.

	it.each(["claude", "codex"])(
		"%s: emits `-- <prompt>` so a '---'-prefixed description is not parsed as a flag",
		async (baseCmd) => {
		const cmd = await resolveAgentCommand(
			makeAgent({ baseCommand: baseCmd }),
			makeConfig({ model: undefined }),
			makeCtx({ taskDescription: "---hello frontmatter" }),
			baseCmd === "claude" ? { sessionId: "11111111-1111-1111-1111-111111111111" } : undefined,
		);

		// Codex / Cursor agents append skill bodies onto the prompt, so we
		// match the prefix `-- '---hello frontmatter` (no closing quote).
		expect(cmd).toContain("-- '---hello frontmatter");
		// The prompt token must not be at the head of args where it could be
		// scanned as an option — it must come strictly after the "--" guard.
		const dashDashIdx = cmd.indexOf(" -- '");
		const promptIdx = cmd.indexOf("'---hello frontmatter");
		expect(dashDashIdx).toBeGreaterThan(0);
		expect(promptIdx).toBeGreaterThan(dashDashIdx);
		},
	);
});

describe("applyBinaryPathOverride", () => {
	let dir: string;
	let claudePath: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dev3-agents-test-"));
		claudePath = join(dir, "claude");
		writeFileSync(claudePath, "#!/bin/sh\n", { mode: 0o755 });
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("fails the launch when the user's path is missing or not executable instead of using the system binary", () => {
		const agent = makeAgent({ baseCommand: "claude", name: "Claude Code" });
		const missing = join(dir, "gone");
		expect(() => applyBinaryPathOverride(agent, { "test-agent": claudePath }, { "test-agent": missing })).toThrow(
			`Custom executable for agent "Claude Code" not found or not executable: ${missing}`,
		);
		const plain = join(dir, "plain");
		writeFileSync(plain, "#!/bin/sh\n", { mode: 0o644 });
		expect(() => applyBinaryPathOverride(makeAgent({ baseCommand: "claude" }), undefined, { "test-agent": plain })).toThrow(/not executable/);
	});
});

// `hooksIntegration` declared a wrapper's HOOK family only; `agentFamily` now
// governs the whole adapter. Same three values, wider reach — carried over in
// place so a user who already declared his wrapper gains resume for free.
describe("migrateOldFormat — hooksIntegration becomes agentFamily", () => {
	it("carries the declared family (and the explicit opt-out) over and drops the old key", () => {
		const [agent, optOut] = migrateOldFormat([
			{ id: "a", name: "Wrapper", baseCommand: "my-claude", configurations: [], hooksIntegration: "claude" },
			{ id: "b", name: "W", baseCommand: "claude", configurations: [], hooksIntegration: "none" },
		]) as any[];
		expect(agent.agentFamily).toBe("claude");
		expect("hooksIntegration" in agent).toBe(false);
		expect(optOut.agentFamily, "opt-out").toBe("none");
	});
});

describe("mergeWithDefaults — preserves user-defined order", () => {
	it("preserves user-reordered agents and configurations", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;
		const codex = DEFAULT_AGENTS.find((a) => a.id === "builtin-codex")!;
		const moved = ["claude-plan", "claude-plan-sonnet5", "claude-default"];
		const reorderedConfigs = [
			...moved.map((id) => claude.configurations.find((c) => c.id === id)!),
			...claude.configurations.filter((c) => !moved.includes(c.id)),
		];
		// User dragged Codex above Claude and reversed a few Claude configs.
		const result = mergeWithDefaults([{ ...codex }, { ...claude, configurations: reorderedConfigs }]);
		expect(result.slice(0, 2).map((a) => a.id), "agent order").toEqual(["builtin-codex", "builtin-claude"]);
		expect(result[1].configurations.slice(0, 3).map((c) => c.id), "config order").toEqual(moved);
	});

	it("moves an untouched Codex Plan preset to GPT-6.2 Sol and leaves an edited one exactly as stored", () => {
		const codex = DEFAULT_AGENTS.find((agent) => agent.id === "builtin-codex")!;
		const shipped = (id: string, name: string) => ({
			...codex.configurations.find((config) => config.id === id)!, name, model: "gpt-6-sol", groupLabel: "GPT-6 Sol", version: 8,
		});
		const plan = shipped("codex-plan", "GPT-6 Sol Plan [High]");
		const bypass = shipped("codex-plan-then-bypass", "GPT-6 Sol Plan → Bypass [High]");
		const merged = (configurations: AgentConfiguration[]) => mergeWithDefaults([{ ...codex, configurations }])
			.find((agent) => agent.id === "builtin-codex")!.configurations.slice(0, configurations.length);

		for (const row of merged([plan, bypass])) expect(row).toEqual(codex.configurations.find((config) => config.id === row.id));
		const edited = [{ ...plan, model: "gpt-6.1-sol" }, { ...bypass, additionalArgs: ["--mine"] }];
		expect(merged(edited)).toEqual(edited);
		expect(merged([{ ...plan, name: "My plan" }])).toEqual([{ ...plan, name: "My plan" }]);
	});

	it("drops the scrollback flag from an untouched Codex preset and keeps it in one the user edited", () => {
		const codex = DEFAULT_AGENTS.find((agent) => agent.id === "builtin-codex")!;
		const shipped = codex.configurations.find((config) => config.id === "codex-default")!;
		const before = { ...shipped, additionalArgs: [...shipped.additionalArgs!.slice(0, 4), "--no-alt-screen", ...shipped.additionalArgs!.slice(4)] };
		const merged = (row: AgentConfiguration) => mergeWithDefaults([{ ...codex, configurations: [row] }])
			.find((agent) => agent.id === "builtin-codex")!.configurations[0];

		expect(merged({ ...before, name: "Mine" })).toEqual({ ...shipped, name: "Mine" });
		const edited = { ...before, additionalArgs: [...before.additionalArgs, "--search"] };
		expect(merged(edited)).toEqual(edited);
	});
});

describe("ensureClaudeMcpApproved", () => {
	let tmp: string;
	let worktree: string;
	let outside: string;

	beforeEach(() => {
		tmp = mkdtempSync(join(tmpdir(), "dev3-mcp-approve-"));
		worktree = join(tmp, "worktree");
		outside = join(tmp, "kit");
		mkdirSync(worktree);
		mkdirSync(outside);
		writeFileSync(join(worktree, ".mcp.json"), "{}");
	});

	afterEach(() => {
		rmSync(tmp, { recursive: true, force: true });
	});

	it("writes nothing when .claude links outside the worktree", () => {
		symlinkSync(outside, join(worktree, ".claude"));
		ensureClaudeMcpApproved(worktree);
		expect(existsSync(join(outside, "settings.local.json"))).toBe(false);
	});
});

describe("applyModelOverride — API profile model beats the preset --model flag", () => {
	it("replaces the preset model when ANTHROPIC_MODEL is in the session env, down to the --model flag", async () => {
		const config = makeConfig({ model: "claude-opus-4-8[1m]" });
		const result = applyModelOverride(config, "claude", { ANTHROPIC_MODEL: "openrouter/custom" });
		expect(result?.model).toBe("openrouter/custom");
		// Original config is not mutated.
		expect(config.model).toBe("claude-opus-4-8[1m]");

		const cmd = await resolveAgentCommand(makeAgent(), applyModelOverride(makeConfig({ model: "sonnet" }), "claude", { ANTHROPIC_MODEL: "my-model" }), makeCtx());
		expect(cmd).toContain("--model my-model");
		expect(cmd).not.toContain("--model sonnet");
	});
});

