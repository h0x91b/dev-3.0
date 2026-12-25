import type { AgentConfiguration, ExternalApp } from "../../../../shared/types";
import { buildCommandPreview, keepDraftExternalApps, normalizeExternalApps, reorderToTarget } from "../utils";

describe("global-settings utils", () => {
	it("filters incomplete external apps before persistence", () => {
		const apps: ExternalApp[] = [
			{ id: "1", name: "Finder", macAppName: "Finder" },
			{ id: "2", name: "  ", macAppName: "Cursor" },
			{ id: "3", name: "VS Code", macAppName: "" },
		];

		expect(normalizeExternalApps(apps)).toEqual([
			{ id: "1", name: "Finder", macAppName: "Finder" },
		]);
	});

	describe("reorderToTarget", () => {
		const items = [
			{ id: "a" },
			{ id: "b" },
			{ id: "c" },
			{ id: "d" },
		];
		const getId = (x: { id: string }) => x.id;

		it("inserts before target", () => {
			expect(reorderToTarget(items, "d", "b", "before", getId)).toEqual([
				{ id: "a" },
				{ id: "d" },
				{ id: "b" },
				{ id: "c" },
			]);
		});
	});

	it("builds preview commands for Claude and Cursor-style agents", () => {
		const claudeConfig: AgentConfiguration = {
			id: "cfg-1",
			name: "Default",
			model: "sonnet",
			permissionMode: "plan",
			effort: "high",
			maxBudgetUsd: 5,
			additionalArgs: ["--verbose"],
			appendPrompt: "extra instructions",
			envVars: { FOO: "bar" },
		};
		const cursorConfig: AgentConfiguration = {
			id: "cfg-2",
			name: "Cursor",
			permissionMode: "bypassPermissions",
		};

		expect(buildCommandPreview("claude", claudeConfig)).toEqual({
			command:
				"claude --model sonnet --permission-mode plan --allow-dangerously-skip-permissions --effort high --max-budget-usd 5 --append-system-prompt-file '…dev3 prompt file…' --verbose '{{TASK_DESCRIPTION}}\\n\\nextra instructions'",
			envLine: "FOO=bar",
		});
		expect(buildCommandPreview("agent", cursorConfig)).toEqual({
			command:
				"agent --force '{{TASK_DESCRIPTION}}\\n\\n…dev3 prompt…'",
			envLine: null,
		});
	});

	it("omits --model for Claude when provider is bedrock", () => {
		const config: AgentConfiguration = {
			id: "c",
			name: "Default",
			model: "claude-opus-4-8[1m]",
		};
		expect(buildCommandPreview("claude", config, "bedrock").command).not.toContain("--model");
	});

	it("Codex on Bedrock: rewrites --model to the mapped id and shows the routing args", () => {
		const config: AgentConfiguration = { id: "c", name: "Codex", model: "gpt-5.6-sol" };
		const { command, envLine } = buildCommandPreview("codex", config, "bedrock-codex");
		expect(command).toContain("--model global.openai.gpt-5.6-sol");
		expect(command).toContain(`-c 'model_provider="amazon-bedrock-runtime"'`);
		// Codex is routed entirely via CLI args — no provider env is injected.
		expect(envLine).toBeNull();
	});

	describe("model roles in the preview", () => {
		const catalog = {
			providers: [{ id: "p1", kind: "openrouter" as const, label: "OpenRouter" }],
			models: [
				{ id: "m1", providerId: "p1", name: "fast-gremlin", modelId: "deepseek/deepseek-chat" },
				{ id: "m2", providerId: "p1", name: "big-brain", modelId: "gpt-5.6-sol" },
			],
		};

		it("Claude: --model names the bound catalog model, never the preset's Claude id", () => {
			const config: AgentConfiguration = {
				id: "c",
				name: "Default",
				model: "claude-fable-5",
				modelRoles: { opus: "m2", sonnet: "m1" },
			};
			const { command, envLine } = buildCommandPreview("claude", config, undefined, undefined, undefined, catalog);
			expect(command).not.toContain("claude-fable-5");
			expect(command).toContain("--model openrouter/big-brain");
			expect(envLine).toContain("ANTHROPIC_DEFAULT_OPUS_MODEL=openrouter/big-brain");
			expect(envLine).toContain("ANTHROPIC_DEFAULT_SONNET_MODEL=openrouter/fast-gremlin");
			// The sentinel that clears a var at launch is not a shell assignment.
			expect(envLine).not.toContain("dev3:unset");
		});
	});
});

// A pushed snapshot never holds a row still being typed (bun stores only launchable apps); adopting it must not delete it.
describe("keepDraftExternalApps", () => {
	const saved = { id: "s1", name: "Fork", macAppName: "Fork" };

	it("keeps a row edited into an unsavable value in its place, so the saved order never swaps", () => {
		const calc = { id: "s2", name: "Calc", macAppName: "Calculator" };
		const editing = { ...saved, macAppName: "/Applications/Fork.app" };
		const merged = keepDraftExternalApps(
			{ externalApps: [calc, editing, { id: "s3", name: "Zed2", macAppName: "Zed" }] } as never,
			{ externalApps: [calc, { id: "s3", name: "Zed2", macAppName: "Zed" }, { id: "s4", name: "New", macAppName: "Nova" }] } as never,
		);
		expect(merged.externalApps?.map((app) => app.id)).toEqual(["s2", "s1", "s3", "s4"]);
		expect(merged.externalApps?.[1]).toBe(editing);
	});
});
