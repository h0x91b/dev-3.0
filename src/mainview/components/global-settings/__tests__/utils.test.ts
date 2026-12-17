import type { AgentConfiguration, ExternalApp } from "../../../../shared/types";
import { DEFAULT_AGENTS } from "../../../../shared/types";
import { OMP_APPROVAL_MODE } from "../../../../shared/agent-adapters/omp-flags";
import {
	AUTO_DIFF_VIEW_WIDTH_THRESHOLD,
	buildCommandPreview,
	keepDraftExternalApps,
	normalizeExternalApps,
	reorderToTarget,
	resolveAutoDiffViewMode,
	resolveDiffViewMode,
	resolveTheme,
	toStoredDiffViewMode,
	toStoredTaskOpenMode,
} from "../utils";
import { getAgentAdapter } from "../../../../shared/agent-adapters";

describe("global-settings utils", () => {
	it("resolves system theme using OS preference", () => {
		expect(resolveTheme("system", true)).toBe("dark");
		expect(resolveTheme("system", false)).toBe("light");
		expect(resolveTheme("light", true)).toBe("light");
	});

	it("stores only non-default task open modes", () => {
		expect(toStoredTaskOpenMode("split")).toBeUndefined();
		expect(toStoredTaskOpenMode("fullscreen")).toBe("fullscreen");
	});

	it("stores diff view modes verbatim so 'auto' can be distinguished from unset", () => {
		expect(toStoredDiffViewMode("split")).toBe("split");
		expect(toStoredDiffViewMode("unified")).toBe("unified");
		expect(toStoredDiffViewMode("auto")).toBe("auto");
	});

	describe("resolveAutoDiffViewMode", () => {
		it("picks unified on laptop-sized screens", () => {
			// MacBook 14" Retina is 1512 CSS px wide, well below 1800
			expect(resolveAutoDiffViewMode(1512)).toBe("unified");
			expect(resolveAutoDiffViewMode(1280)).toBe("unified");
			expect(resolveAutoDiffViewMode(1728)).toBe("unified");
			expect(resolveAutoDiffViewMode(AUTO_DIFF_VIEW_WIDTH_THRESHOLD - 1)).toBe(
				"unified",
			);
		});

		it("picks split on external-monitor-sized screens", () => {
			expect(resolveAutoDiffViewMode(AUTO_DIFF_VIEW_WIDTH_THRESHOLD)).toBe(
				"split",
			);
			expect(resolveAutoDiffViewMode(1920)).toBe("split");
			expect(resolveAutoDiffViewMode(2560)).toBe("split");
			expect(resolveAutoDiffViewMode(3840)).toBe("split");
		});
	});

	describe("resolveDiffViewMode", () => {
		it("honours explicit preferences regardless of screen size", () => {
			expect(resolveDiffViewMode("split", 1280)).toBe("split");
			expect(resolveDiffViewMode("unified", 3840)).toBe("unified");
		});

		it("falls back to auto when preference is undefined", () => {
			expect(resolveDiffViewMode(undefined, 1512)).toBe("unified");
			expect(resolveDiffViewMode(undefined, 2560)).toBe("split");
		});

		it("treats 'auto' explicitly the same as undefined", () => {
			expect(resolveDiffViewMode("auto", 1512)).toBe("unified");
			expect(resolveDiffViewMode("auto", 2560)).toBe("split");
		});
	});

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

		it("inserts after target", () => {
			expect(reorderToTarget(items, "a", "c", "after", getId)).toEqual([
				{ id: "b" },
				{ id: "c" },
				{ id: "a" },
				{ id: "d" },
			]);
		});

		it("returns unchanged when source equals target", () => {
			expect(reorderToTarget(items, "b", "b", "before", getId)).toBe(items);
		});

		it("returns unchanged when source is missing", () => {
			expect(reorderToTarget(items, "x", "b", "before", getId)).toBe(items);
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

	it("previews OpenCode V2 as a TUI attached to the managed session", () => {
		const preset = { id: "o", name: "OpenCode", model: "openai/gpt-5" };
		expect(buildCommandPreview("opencode", preset).command).toContain("opencode --model openai/gpt-5");
		expect(buildCommandPreview("opencode", preset, undefined, undefined, undefined, undefined, "v2").command)
			.toBe("opencode --server <managed-server> --session <saved-session>");
	});

	it("previews omp with the flags omp actually receives", () => {
		expect(buildCommandPreview("omp", { id: "o", name: "YOLO (X-High)", permissionMode: "bypassPermissions", effort: "xhigh", maxBudgetUsd: 5 }).command)
			.toBe("omp --approval-mode yolo --thinking xhigh --append-system-prompt '…dev3 prompt file…' -- '{{TASK_DESCRIPTION}}'");
		// No flag would mean omp's own tier (`yolo`), so the launcher says
		// always-ask for default, plan and auto — and the preview must show it.
		for (const permissionMode of ["default", "plan", "auto"] as const) {
			expect(buildCommandPreview("omp", { id: "o", name: "Plan", permissionMode }).command)
				.toBe("omp --approval-mode always-ask --append-system-prompt '…dev3 prompt file…' -- '{{TASK_DESCRIPTION}}'");
		}
		expect(buildCommandPreview("omp", { id: "o", name: "Default" }).command)
			.toBe("omp --approval-mode always-ask --append-system-prompt '…dev3 prompt file…' -- '{{TASK_DESCRIPTION}}'");
	});

	it("previews omp without doubling a flag the preset's own args already carry", () => {
		expect(buildCommandPreview("omp", { id: "o", name: "x", effort: "high", additionalArgs: ["--thinking", "max"] }).command)
			.toBe("omp --approval-mode always-ask --append-system-prompt '…dev3 prompt file…' --thinking max -- '{{TASK_DESCRIPTION}}'");
		expect(buildCommandPreview("omp", { id: "o", name: "x", additionalArgs: ["--approval-mode=yolo"] }).command)
			.toBe("omp --append-system-prompt '…dev3 prompt file…' --approval-mode=yolo -- '{{TASK_DESCRIPTION}}'");
	});

	it("never previews a shipped omp preset with the generic flags omp does not take", () => {
		// The preview is a hand-kept mirror of the launcher. For omp a stale copy
		// is worse than cosmetic: it shows --permission-mode, which the launcher
		// replaced because a wrong approval value falls silently into yolo.
		const omp = DEFAULT_AGENTS.find((a) => a.id === "builtin-omp")!;
		for (const config of omp.configurations) {
			const { command } = buildCommandPreview("omp", config);
			expect(command).not.toMatch(/--permission-mode|--effort|--max-budget-usd/);
			expect(command).toContain(`--approval-mode ${OMP_APPROVAL_MODE[config.permissionMode ?? "default"]}`);
			expect(command.match(/--thinking/g)?.length ?? 0).toBeLessThanOrEqual(1);
		}
	});

	it("previews plain pi with only the flags pi defines", () => {
		expect(buildCommandPreview("pi", { id: "p", name: "x", model: "anthropic/claude-sonnet-5", permissionMode: "bypassPermissions", effort: "high", maxBudgetUsd: 5 }).command)
			.toBe("pi --model anthropic/claude-sonnet-5 --thinking high --append-system-prompt '…dev3 prompt file…' -- '{{TASK_DESCRIPTION}}'");
		const pi = DEFAULT_AGENTS.find((a) => a.id === "builtin-pi")!;
		for (const config of pi.configurations) {
			expect(buildCommandPreview("pi", config).command).not.toMatch(/--permission-mode|--approval-mode|--effort|--max-budget-usd|--hook/);
		}
	});

	it("omits --model for Claude when provider is bedrock", () => {
		const config: AgentConfiguration = {
			id: "c",
			name: "Default",
			model: "claude-opus-4-8[1m]",
		};
		expect(buildCommandPreview("claude", config, "bedrock").command).not.toContain("--model");
	});

	it("keeps --model for Claude on the anthropic provider (default)", () => {
		const config: AgentConfiguration = {
			id: "c",
			name: "Default",
			model: "claude-opus-4-8[1m]",
		};
		expect(buildCommandPreview("claude", config, "anthropic").command).toContain(
			"--model 'claude-opus-4-8[1m]'",
		);
		// No provider arg → unchanged (back-compat)
		expect(buildCommandPreview("claude", config).command).toContain("--model");
	});

	it("ignores a provider registered for a different agent command", () => {
		// "bedrock" is Claude's backend — a codex preview must not react to it.
		const config: AgentConfiguration = { id: "c", name: "Codex", model: "gpt-5.5" };
		expect(buildCommandPreview("codex", config, "bedrock").command).toContain("--model gpt-5.5");
	});

	it("Codex on Bedrock: rewrites --model to the mapped id and shows the routing args", () => {
		const config: AgentConfiguration = { id: "c", name: "Codex", model: "gpt-5.6-sol" };
		const { command, envLine } = buildCommandPreview("codex", config, "bedrock-codex");
		expect(command).toContain("--model global.openai.gpt-5.6-sol");
		expect(command).toContain(`-c 'model_provider="amazon-bedrock-runtime"'`);
		// Codex is routed entirely via CLI args — no provider env is injected.
		expect(envLine).toBeNull();
	});

	it("Codex on Bedrock: a per-model override wins in the preview", () => {
		const config: AgentConfiguration = { id: "c", name: "Codex", model: "gpt-5.6-sol" };
		const { command } = buildCommandPreview("codex", config, "bedrock-codex", {
			"bedrock-codex": { modelOverrides: { "gpt-5.6-sol": "openai.custom-id" } },
		});
		expect(command).toContain("--model openai.custom-id");
	});

	it("surfaces the injected provider env in the preview env line", () => {
		const config: AgentConfiguration = {
			id: "c",
			name: "Default",
			model: "claude-opus-4-8[1m]",
		};
		const { envLine } = buildCommandPreview("claude", config, "bedrock");
		expect(envLine).toContain("CLAUDE_CODE_USE_BEDROCK=1");
		expect(envLine).toContain("ANTHROPIC_MODEL=global.anthropic.claude-opus-4-8[1m]");
	});

	it("provider env respects the selected geo and model overrides", () => {
		const config: AgentConfiguration = {
			id: "c",
			name: "Default",
			model: "claude-opus-4-8[1m]",
		};
		const { envLine } = buildCommandPreview("claude", config, "bedrock", {
			bedrock: {
				geo: "eu",
				modelOverrides: { "claude-opus-4-8[1m]": "arn:aws:bedrock:custom" },
			},
		});
		expect(envLine).toContain("ANTHROPIC_MODEL=arn:aws:bedrock:custom");
	});

	it("config envVars win over provider env in the preview", () => {
		const config: AgentConfiguration = {
			id: "c",
			name: "Default",
			model: "claude-opus-4-8[1m]",
			envVars: { ANTHROPIC_MODEL: "my-manual-model" },
		};
		const { envLine } = buildCommandPreview("claude", config, "bedrock");
		expect(envLine).toContain("ANTHROPIC_MODEL=my-manual-model");
		expect(envLine).toContain("CLAUDE_CODE_USE_BEDROCK=1");
	});

	it("keeps the env line free of provider vars on the anthropic default", () => {
		const config: AgentConfiguration = {
			id: "c",
			name: "Default",
			model: "claude-opus-4-8[1m]",
		};
		expect(buildCommandPreview("claude", config, "anthropic").envLine).toBeNull();
	});

	// The preview is a hand-written mirror of the launcher (the renderer must not
	// import the adapters — that would pull every skill body into the app bundle),
	// so nothing but a test keeps the two in step. Copilot shipped with the mirror
	// missing `-i` and showing Claude's `--permission-mode`; this is that guard.
	describe("Copilot preview mirrors the copilot adapter", () => {
		const ctx = {
			taskTitle: "T",
			taskDescription: "{{TASK_DESCRIPTION}}",
			projectName: "p",
			projectPath: "/p",
			worktreePath: "/w",
		};
		const cases: Partial<AgentConfiguration>[] = [
			{ model: "auto" },
			{ model: "auto", permissionMode: "bypassPermissions" },
			{ model: "auto", permissionMode: "plan", effort: "high" },
			{ model: "auto", effort: "xhigh" },
			{ model: "gpt-5.6-sol", permissionMode: "bypassPermissions", effort: "xhigh" },
			{ permissionMode: "acceptEdits" },
			{ permissionMode: "dontAsk" },
			{ model: "claude-opus-5", maxBudgetUsd: 12 },
		];

		it.each(cases)("%o", (partial) => {
			const config: AgentConfiguration = { id: "c", name: "C", ...partial };
			const fromAdapter = getAgentAdapter("copilot")
				.launchArgs("copilot", config, ctx)
				.join(" ");
			expect(buildCommandPreview("copilot", config).command).toBe(fromAdapter);
		});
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

		it("Codex: shows the routing args the launch actually passes", () => {
			const config: AgentConfiguration = {
				id: "c",
				name: "Codex",
				model: "gpt-5.6-sol",
				modelRoles: { main: "m2" },
			};
			const { command } = buildCommandPreview("codex", config, undefined, undefined, undefined, catalog);
			expect(command).toContain(`-c 'model_provider="dev3"'`);
			expect(command).toContain(`-c 'model="openrouter/big-brain"'`);
		});

		it("leaves the preview alone when no role is bound", () => {
			const config: AgentConfiguration = { id: "c", name: "Default", model: "claude-fable-5" };
			expect(buildCommandPreview("claude", config, undefined, undefined, undefined, catalog).command).toContain(
				"--model claude-fable-5",
			);
		});

		it("leaves the preview alone when a binding points at a deleted model", () => {
			const config: AgentConfiguration = {
				id: "c",
				name: "Default",
				model: "claude-fable-5",
				modelRoles: { opus: "gone" },
			};
			// The launch refuses this preset outright; the preview must not
			// invent a route that will never happen.
			expect(buildCommandPreview("claude", config, undefined, undefined, undefined, catalog).command).toContain(
				"--model claude-fable-5",
			);
		});

		it("config envVars still win over the routing env", () => {
			const config: AgentConfiguration = {
				id: "c",
				name: "Default",
				model: "claude-fable-5",
				modelRoles: { opus: "m2" },
				envVars: { ANTHROPIC_BASE_URL: "http://my-own-proxy" },
			};
			const { envLine } = buildCommandPreview("claude", config, undefined, undefined, undefined, catalog);
			expect(envLine).toContain("ANTHROPIC_BASE_URL=http://my-own-proxy");
		});
	});
});

// A pushed snapshot never holds a row still being typed (bun stores only launchable apps); adopting it must not delete it.
describe("keepDraftExternalApps", () => {
	const saved = { id: "s1", name: "Fork", macAppName: "Fork" };
	it("keeps blank and unsavable rows from the local copy after the host's own", () => {
		const blank = { id: "d1", name: "Mine", macAppName: "" };
		const path = { id: "d2", name: "Path", macAppName: "/Applications/X.app" };
		const merged = keepDraftExternalApps(
			{ externalApps: [saved, blank, path] } as never,
			{ externalApps: [saved], theme: "dark" } as never,
		);
		expect(merged.externalApps).toEqual([saved, blank, path]);
		expect(merged.theme).toBe("dark");
	});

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

	it("takes the host's list as is when nothing is being typed, so a removal elsewhere sticks", () => {
		const host = { externalApps: [] } as never;
		expect(keepDraftExternalApps({ externalApps: [saved] } as never, host)).toBe(host);
	});
});
