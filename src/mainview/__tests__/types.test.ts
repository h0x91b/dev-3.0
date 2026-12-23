import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import {
	compareTaskSortRank,
	isLiftedCoordinator,
	isPinnedCoordinator,
	isTaskAgentExited,
	isTaskAgentless,
	isTaskDisconnected,
	isTaskWorking,
	taskAgentSessionLooksLive,
	taskSortRank,
	hexToRgb,
	titleFromDescription,
	extractRepoName,
	formatStatus,
	ALL_STATUSES,
	ACTIVE_STATUSES,
	STATUS_LABELS,
	STATUS_COLORS,
	STATUS_COLORS_LIGHT,
	DEFAULT_AGENTS,
	DEFAULT_CLAUDE_CONFIG_ID,
	DEFAULT_EXTERNAL_APPS,
	getPrimaryStopTarget,
	LABEL_COLORS,
	isBuiltinOpsProject,
	projectDisplayName,
	normalizeProjectName,
	BUILTIN_OPS_BOARD_NAME,
	PROJECT_NAME_MAX_LENGTH,
	orderProjectsForDisplay,
	buildTaskDialogSubject,
	orderSpaces,
	spacesOfProject,
	isSpaceSensitive,
	normalizeTaskType,
	taskCompletesManually,
	withPresetPrompt,
	withoutPresetPrompt,
} from "../../shared/types";
import type { Label, Project, Space, Task, TaskStatus } from "../../shared/types";

// ---- hexToRgb ----

describe("hexToRgb", () => {
	it("converts standard hex color to RGB string", () => {
		expect(hexToRgb("#ff8040")).toBe("255 128 64");
	});

	it("converts black", () => {
		expect(hexToRgb("#000000")).toBe("0 0 0");
	});

	it("converts white", () => {
		expect(hexToRgb("#ffffff")).toBe("255 255 255");
	});

	it("converts pure red", () => {
		expect(hexToRgb("#ff0000")).toBe("255 0 0");
	});

	it("converts pure green", () => {
		expect(hexToRgb("#00ff00")).toBe("0 255 0");
	});

	it("converts pure blue", () => {
		expect(hexToRgb("#0000ff")).toBe("0 0 255");
	});

	it("handles lowercase hex digits", () => {
		expect(hexToRgb("#aabbcc")).toBe("170 187 204");
	});

	it("handles uppercase hex digits", () => {
		expect(hexToRgb("#AABBCC")).toBe("170 187 204");
	});
});

// ---- titleFromDescription ----

describe("titleFromDescription", () => {
	it("returns short text unchanged", () => {
		expect(titleFromDescription("Fix login bug")).toBe("Fix login bug");
	});

	it("returns empty string unchanged", () => {
		expect(titleFromDescription("")).toBe("");
	});

	it("returns text at exactly maxLen unchanged", () => {
		const text = "a".repeat(80);
		expect(titleFromDescription(text)).toBe(text);
	});

	it("truncates long text at word boundary with ellipsis", () => {
		const words = "word ".repeat(20).trim(); // 99 chars
		const result = titleFromDescription(words, 50);
		expect(result.endsWith("\u2026")).toBe(true);
		expect(result.length).toBeLessThanOrEqual(51); // 50 + ellipsis
		// Should cut at a space boundary
		expect(result.slice(0, -1).endsWith(" ")).toBe(false);
	});

	it("truncates without word boundary when last space is too early", () => {
		// Create text where the only space is very early (< 40% of maxLen)
		const text = "Hi " + "x".repeat(100);
		const result = titleFromDescription(text, 50);
		expect(result).toBe(text.slice(0, 50) + "\u2026");
	});

	it("replaces newlines with spaces", () => {
		expect(titleFromDescription("line1\nline2\nline3")).toBe(
			"line1 line2 line3",
		);
	});

	it("trims whitespace", () => {
		expect(titleFromDescription("  hello  ")).toBe("hello");
	});

	it("respects custom maxLen", () => {
		const text = "one two three four five six seven";
		const result = titleFromDescription(text, 15);
		expect(result.endsWith("\u2026")).toBe(true);
		expect(result.length).toBeLessThanOrEqual(16);
	});

	it("handles text with only newlines and spaces", () => {
		expect(titleFromDescription("\n\n  \n")).toBe("");
	});

	it("truncates at last space when it falls after 40% threshold", () => {
		// "aaaa bbbbb ccccc ddddd eeeee" = 29 chars, maxLen=20
		// slice(0,20) = "aaaa bbbbb ccccc ddd", lastSpace at index 15
		// 15 > 20*0.4=8, so it should cut at space
		const text = "aaaa bbbbb ccccc ddddd eeeee";
		const result = titleFromDescription(text, 20);
		expect(result).toBe("aaaa bbbbb ccccc\u2026");
	});
});

// ---- extractRepoName ----

describe("extractRepoName", () => {
	it("extracts name from HTTPS URL with .git", () => {
		expect(extractRepoName("https://github.com/user/my-repo.git")).toBe("my-repo");
	});

	it("extracts name from HTTPS URL without .git", () => {
		expect(extractRepoName("https://github.com/user/my-repo")).toBe("my-repo");
	});

	it("extracts name from SSH URL", () => {
		expect(extractRepoName("git@github.com:user/my-repo.git")).toBe("my-repo");
	});

	it("handles trailing slashes", () => {
		expect(extractRepoName("https://github.com/user/my-repo/")).toBe("my-repo");
	});

	it("handles multiple trailing slashes", () => {
		expect(extractRepoName("https://github.com/user/my-repo///")).toBe("my-repo");
	});

	it("handles trailing slash and .git", () => {
		expect(extractRepoName("https://github.com/user/my-repo.git/")).toBe("my-repo");
	});

	it("returns fallback for empty input", () => {
		expect(extractRepoName("")).toBe("cloned-repo");
	});

	it("extracts from GitLab-style nested URL", () => {
		expect(extractRepoName("https://gitlab.com/group/subgroup/project.git")).toBe("project");
	});
});

// ---- Constants: ALL_STATUSES ----

describe("ALL_STATUSES", () => {
	it("contains all 8 statuses", () => {
		expect(ALL_STATUSES).toHaveLength(8);
	});

	it("includes every expected status", () => {
		const expected: TaskStatus[] = [
			"todo",
			"in-progress",
			"user-questions",
			"review-by-user",
			"review-by-colleague",
			"review-by-ai",
			"completed",
			"cancelled",
		];
		for (const s of expected) {
			expect(ALL_STATUSES).toContain(s);
		}
	});

	it("has no duplicates", () => {
		expect(new Set(ALL_STATUSES).size).toBe(ALL_STATUSES.length);
	});
});

// ---- Constants: ACTIVE_STATUSES ----

describe("ACTIVE_STATUSES", () => {
	it("is a subset of ALL_STATUSES", () => {
		for (const s of ACTIVE_STATUSES) {
			expect(ALL_STATUSES).toContain(s);
		}
	});

	it("does not include terminal statuses", () => {
		expect(ACTIVE_STATUSES).not.toContain("todo");
		expect(ACTIVE_STATUSES).not.toContain("completed");
		expect(ACTIVE_STATUSES).not.toContain("cancelled");
	});

	it("includes all work-in-progress statuses", () => {
		expect(ACTIVE_STATUSES).toContain("in-progress");
		expect(ACTIVE_STATUSES).toContain("user-questions");
		expect(ACTIVE_STATUSES).toContain("review-by-user");
		expect(ACTIVE_STATUSES).toContain("review-by-ai");
	});
});

describe("getPrimaryStopTarget", () => {
	it("defaults to review-by-user when automatic review is disabled", () => {
		expect(getPrimaryStopTarget(false)).toBe("review-by-user");
		expect(getPrimaryStopTarget(undefined)).toBe("review-by-user");
	});

	it("returns review-by-ai when automatic review is enabled", () => {
		expect(getPrimaryStopTarget(true)).toBe("review-by-ai");
		expect(getPrimaryStopTarget(true, null)).toBe("review-by-ai");
	});

	// #2127: a coordinator, an audit and a review of someone else's PR have no diff to review.
	it.each(["coordinator", "pr-review", "board-cleanup"] as const)(
		"skips automatic review for a %s task", (taskType) => {
			expect(getPrimaryStopTarget(true, taskType)).toBe("review-by-user");
		},
	);
});

// ---- Constants: STATUS_LABELS ----

describe("STATUS_LABELS", () => {
	it("has a label for every status in ALL_STATUSES", () => {
		for (const s of ALL_STATUSES) {
			expect(STATUS_LABELS[s]).toBeDefined();
			expect(typeof STATUS_LABELS[s]).toBe("string");
			expect(STATUS_LABELS[s].length).toBeGreaterThan(0);
		}
	});
});

// ---- Constants: STATUS_COLORS ----

describe("STATUS_COLORS", () => {
	it("has a color for every status in ALL_STATUSES", () => {
		for (const s of ALL_STATUSES) {
			expect(STATUS_COLORS[s]).toBeDefined();
		}
	});

	it("all colors are valid hex format", () => {
		for (const s of ALL_STATUSES) {
			expect(STATUS_COLORS[s]).toMatch(/^#[0-9a-fA-F]{6}$/);
		}
	});
});

// ---- Constants: STATUS_COLORS_LIGHT ----

describe("STATUS_COLORS_LIGHT", () => {
	it("has a color for every status in ALL_STATUSES", () => {
		for (const s of ALL_STATUSES) {
			expect(STATUS_COLORS_LIGHT[s]).toBeDefined();
		}
	});

	it("all colors are valid hex format", () => {
		for (const s of ALL_STATUSES) {
			expect(STATUS_COLORS_LIGHT[s]).toMatch(/^#[0-9a-fA-F]{6}$/);
		}
	});

	it("has different colors from dark theme", () => {
		for (const s of ALL_STATUSES) {
			expect(STATUS_COLORS_LIGHT[s]).not.toBe(STATUS_COLORS[s]);
		}
	});
});

// ---- Constants: DEFAULT_AGENTS ----

describe("DEFAULT_AGENTS", () => {
	it("contains at least one agent", () => {
		expect(DEFAULT_AGENTS.length).toBeGreaterThan(0);
	});

	it("each agent has required fields", () => {
		for (const agent of DEFAULT_AGENTS) {
			expect(agent.id).toBeTruthy();
			expect(agent.name).toBeTruthy();
			expect(agent.baseCommand).toBeTruthy();
			expect(Array.isArray(agent.configurations)).toBe(true);
			expect(agent.configurations.length).toBeGreaterThan(0);
		}
	});

	it("each configuration has id and name", () => {
		for (const agent of DEFAULT_AGENTS) {
			for (const config of agent.configurations) {
				expect(config.id).toBeTruthy();
				expect(config.name).toBeTruthy();
			}
		}
	});

	it("defaultConfigId references a valid configuration", () => {
		for (const agent of DEFAULT_AGENTS) {
			if (agent.defaultConfigId) {
				const ids = agent.configurations.map((c) => c.id);
				expect(ids).toContain(agent.defaultConfigId);
			}
		}
	});

	it("includes Claude agent", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		expect(claude).toBeDefined();
		expect(claude!.baseCommand).toBe("claude");
	});

	it("mirrors the Opus 5.5 and Sonnet 5.5 preset matrices for Opus 5.6 and Sonnet 5.6", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;
		for (const [next, prev, model] of [
			["opus56", "opus55", "claude-opus-5-6[1m]"],
			["sonnet56", "sonnet55", "claude-sonnet-5-6"],
		] as const) {
			const nextConfigs = claude.configurations.filter((c) => new RegExp(`-${next}(-|$)`).test(c.id));
			const prevConfigs = claude.configurations.filter((c) => new RegExp(`-${prev}(-|$)`).test(c.id));
			expect(nextConfigs.map((c) => c.id)).toEqual(prevConfigs.map((c) => c.id.replace(prev, next)));
			for (const [i, config] of nextConfigs.entries()) {
				const twin = prevConfigs[i];
				expect(config.model, config.id).toBe(model);
				expect({ ...config, id: twin.id, name: twin.name, model: twin.model }, config.id).toEqual(twin);
			}
		}
	});

	it("lists Opus 5.6 / Sonnet 5.6 right above their 5.5 twins, with Sonnet 5.6 never the default", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;
		const ids = claude.configurations.map((c) => c.id);
		for (const id of ids.filter((i) => /-(opus|sonnet)56(-|$)/.test(i))) {
			expect(ids.indexOf(id.replace("56", "55")), id).toBe(ids.indexOf(id) + 1);
		}
		expect(claude.configurations.find((c) => c.id === claude.defaultConfigId)?.model).not.toMatch(/sonnet/);
	});

	it("uses the pinned 1M Fable 5.2 model in Fable 5.2 presets", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const fable52Configs = claude!.configurations.filter((config) => /-fable52(-|$)/.test(config.id));
		expect(fable52Configs.map((c) => c.id)).toEqual([
			"claude-auto-fable52-medium",
			"claude-auto-fable52-high",
			"claude-auto-fable52-xhigh",
			"claude-bypass-fable52-medium",
			"claude-bypass-fable52-high",
			"claude-bypass-fable52-xhigh",
			"claude-default-fable52",
			"claude-plan-fable52",
			"claude-approvals-fable52",
		]);
		for (const config of fable52Configs) {
			expect(config.model).toBe("claude-fable-5-2[1m]");
		}
	});

	it("lists Fable 5.2 ahead of Fable 5.1 in every Claude mode group", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const ids = claude!.configurations.map((c) => c.id);
		const modes = ["claude-auto-", "claude-bypass-", "claude-default", "claude-plan", "claude-approvals"];
		for (const mode of modes) {
			const tiered = mode === "claude-auto-" || mode === "claude-bypass-";
			const fable52 = ids.indexOf(tiered ? `${mode}fable52-medium` : `${mode}-fable52`);
			const fable51 = ids.indexOf(tiered ? `${mode}fable51-medium` : `${mode}-fable51`);
			expect(fable52, mode).toBeGreaterThanOrEqual(0);
			expect(fable52, mode).toBeLessThan(fable51);
		}
	});

	it("uses the pinned 1M Fable 5.1 model in Fable 5.1 presets", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const fable51Configs = claude!.configurations.filter((config) => /-fable51(-|$)/.test(config.id));
		expect(fable51Configs.map((c) => c.id)).toEqual([
			"claude-auto-fable51-medium",
			"claude-auto-fable51-high",
			"claude-auto-fable51-xhigh",
			"claude-bypass-fable51-medium",
			"claude-bypass-fable51-high",
			"claude-bypass-fable51-xhigh",
			"claude-default-fable51",
			"claude-plan-fable51",
			"claude-approvals-fable51",
		]);
		for (const config of fable51Configs) {
			expect(config.model).toBe("claude-fable-5-1[1m]");
		}
	});

	it("lists Fable 5.1 ahead of Fable 5 in every Claude mode group", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const ids = claude!.configurations.map((c) => c.id);
		const modes = ["claude-auto-", "claude-bypass-", "claude-default", "claude-plan", "claude-approvals"];
		for (const mode of modes) {
			const fable51 = ids.indexOf(mode === "claude-auto-" || mode === "claude-bypass-" ? `${mode}fable51-medium` : `${mode}-fable51`);
			const fable5 = ids.indexOf(mode === "claude-auto-" || mode === "claude-bypass-" ? `${mode}fable5-medium` : mode);
			expect(fable51, mode).toBeGreaterThanOrEqual(0);
			expect(fable51, mode).toBeLessThan(fable5);
		}
	});

	it("uses the pinned Opus 5 model in Opus 5 presets", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		expect(claude).toBeDefined();

		const opus5Configs = claude!.configurations.filter((config) => /-opus5(-|$)/.test(config.id));
		expect(opus5Configs.length).toBeGreaterThan(0);
		for (const config of opus5Configs) {
			expect(config.model).toBe("claude-opus-5[1m]");
		}
	});

	it("uses the pinned 1M Opus 5.5 model in Opus 5.5 presets", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const opus55Configs = claude!.configurations.filter((config) => /-opus55(-|$)/.test(config.id));
		expect(opus55Configs.map((c) => c.id)).toEqual([
			"claude-auto-opus55-medium",
			"claude-auto-opus55-high",
			"claude-auto-opus55-xhigh",
			"claude-bypass-opus55-medium",
			"claude-bypass-opus55-high",
			"claude-bypass-opus55-xhigh",
			"claude-default-opus55",
			"claude-plan-opus55",
			"claude-approvals-opus55",
		]);
		for (const config of opus55Configs) {
			expect(config.model).toBe("claude-opus-5-5[1m]");
		}
	});

	it("defaults Claude to the explicit 1M Opus 5.6 id at Medium effort", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		expect(claude!.defaultConfigId).toBe("claude-auto-opus56-medium");
		expect(DEFAULT_CLAUDE_CONFIG_ID).toBe(claude!.defaultConfigId);

		const cfg = claude!.configurations.find((c) => c.id === claude!.defaultConfigId);
		expect(cfg!.model).toBe("claude-opus-5-6[1m]");
		expect(cfg!.effort).toBe("medium");
		expect(cfg!.permissionMode).toBe("auto");
	});

	it("lists Opus 5.5 directly ahead of Opus 5 in every Claude mode group", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const ids = claude!.configurations.map((c) => c.id);
		for (const opus5 of ids.filter((id) => /-opus5(-|$)/.test(id))) {
			expect(ids[ids.indexOf(opus5) - 1], opus5).toBe(opus5.replace("-opus5", "-opus55"));
		}
	});

	it("lists Opus 5 ahead of Opus 4.8 in every Claude mode group", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const ids = claude!.configurations.map((c) => c.id);
		const firstIndexOf = (needle: string) => ids.findIndex((id) => id.includes(needle));
		expect(firstIndexOf("-opus5")).toBeLessThan(firstIndexOf("-opus48"));
	});

	it("uses the pinned Sonnet 5 model in Sonnet 5 presets", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		expect(claude).toBeDefined();

		const sonnetConfigs = claude!.configurations.filter((config) => /-sonnet5(-|$)/.test(config.id));
		expect(sonnetConfigs.length).toBeGreaterThan(0);
		for (const config of sonnetConfigs) {
			expect(config.model).toBe("claude-sonnet-5");
			expect(config.version).toBeGreaterThan(0);
		}
	});

	it("uses the native-1M Sonnet 5.5 model in Sonnet 5.5 presets", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const sonnet55Configs = claude!.configurations.filter((config) => /-sonnet55(-|$)/.test(config.id));
		expect(sonnet55Configs.map((c) => c.id)).toEqual([
			"claude-auto-sonnet55-medium",
			"claude-auto-sonnet55-xhigh",
			"claude-bypass-sonnet55-medium",
			"claude-bypass-sonnet55-xhigh",
			"claude-default-sonnet55",
			"claude-plan-sonnet55",
			"claude-approvals-sonnet55",
		]);
		for (const config of sonnet55Configs) {
			expect(config.model).toBe("claude-sonnet-5-5");
		}
	});

	it("lists Sonnet 5.5 directly ahead of Sonnet 5 in every Claude mode group", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const ids = claude!.configurations.map((c) => c.id);
		for (const sonnet5 of ids.filter((id) => /-sonnet5(-|$)/.test(id))) {
			expect(ids[ids.indexOf(sonnet5) - 1], sonnet5).toBe(sonnet5.replace("-sonnet5", "-sonnet55"));
		}
	});

	it("ships Haiku 5.5 in every Claude mode, without effort tiers", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		const haiku = claude!.configurations.filter((config) => config.model === "claude-haiku-5-5");
		expect(haiku.map((c) => c.id)).toEqual([
			"claude-auto-haiku55",
			"claude-bypass-haiku55",
			"claude-default-haiku55",
			"claude-plan-haiku55",
			"claude-approvals-haiku55",
		]);
		for (const config of haiku) expect(config.effort).toBeUndefined();
		expect(claude!.defaultConfigId).toBe("claude-auto-opus56-medium");
	});

	it("keeps Claude's default on Opus 5.6, not the new Sonnet 5.6", () => {
		const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
		expect(claude!.defaultConfigId).toBe("claude-auto-opus56-medium");
	});

	it("uses GPT-6.3 Astra Medium bypass as the default Codex configuration", () => {
		const codex = DEFAULT_AGENTS.find((a) => a.id === "builtin-codex");
		expect(codex).toBeDefined();

		const cfg = codex!.configurations.find((c) => c.id === "codex-default");
		expect(cfg).toBeDefined();
		expect(cfg!.name).toBe("GPT-6.3 Astra Bypass [Medium] — Default");
		expect(cfg!.model).toBe("gpt-6.3-astra");
		expect(codex!.defaultConfigId).toBe("codex-default");
		expect(cfg!.additionalArgs).toContain("--sandbox");
		expect(cfg!.additionalArgs).toContain("danger-full-access");
		expect(cfg!.additionalArgs).toContain('model_reasoning_effort="medium"');
		expect(cfg!.additionalArgs).not.toContain('default_permissions="dev3"');
	});

	it("leads with the newest generation, GPT-6.3 Astra, then the GPT-6 tiers ahead of GPT-5.x", () => {
		const codex = DEFAULT_AGENTS.find((a) => a.id === "builtin-codex");
		expect(codex).toBeDefined();

		const modelOrder = codex!.configurations
			.map((config) => config.model)
			.filter((model, index, models) => model != null && models.indexOf(model) === index);
		expect(modelOrder).toEqual(["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.5"]);

		const modesFor = (model: string) => codex!.configurations
			.filter((config) => config.model === model)
			.map((config) => config.modeLabel);
		expect(modesFor("gpt-6.3-astra")).toEqual([
			"Bypass [Medium] — Default", "Bypass [Low]", "Bypass [High]", "Bypass [X-High]", "Bypass [Max]", "Bypass [Ultra]",
			"Standard [Medium]", "Standard [Low]", "Standard [High]", "Standard [X-High]", "Standard [Max]", "Standard [Ultra]",
		]);
		for (const model of ["gpt-6.2-astra", "gpt-6-astra", "gpt-6-sol"]) {
			expect(modesFor(model)).toEqual([
				"Bypass [Medium]", "Bypass [Low]", "Bypass [High]", "Bypass [X-High]", "Bypass [Max]", "Bypass [Ultra]",
				"Standard [Medium]", "Standard [Low]", "Standard [High]", "Standard [X-High]", "Standard [Max]", "Standard [Ultra]",
			]);
		}
		expect(modesFor("gpt-6.1-sol")).toEqual([
			"Bypass [Medium]", "Bypass [Low]", "Bypass [High]", "Bypass [X-High]", "Bypass [Max]", "Bypass [Ultra]",
			"Standard [Medium]", "Standard [Low]", "Standard [High]", "Standard [X-High]", "Standard [Max]", "Standard [Ultra]",
		]);
		expect(modesFor("gpt-6.2-sol")).toEqual([
			"Bypass [Medium]", "Bypass [Low]", "Bypass [High]", "Bypass [X-High]", "Bypass [Max]", "Bypass [Ultra]",
			"Standard [Medium]", "Standard [Low]", "Standard [High]", "Standard [X-High]", "Standard [Max]", "Standard [Ultra]",
			"Plan [High]", "Plan → Bypass [High]",
		]);
		expect(modesFor("gpt-6-luna")).toEqual([
			"Bypass [Medium]", "Bypass [High]", "Bypass [X-High]", "Bypass [Max]",
			"Standard [Medium]", "Standard [High]",
		]);
		expect(modesFor("gpt-5.6-luna")).toEqual([
			"Bypass [X-High]",
			"Bypass [Max]", "Bypass [High]", "Bypass [Medium]",
			"Standard [Medium]", "Standard [High]",
		]);
		expect(modesFor("gpt-5.6-sol")).toEqual([
			"Bypass [Low]", "Bypass [Medium]", "Bypass [High]", "Bypass [X-High]", "Bypass [Max]", "Bypass [Ultra]",
			"Standard [Low]", "Standard [Medium]", "Standard [High]", "Standard [X-High]", "Standard [Max]", "Standard [Ultra]",
		]);
		for (const model of ["gpt-6.1-terra", "gpt-5.6-terra"]) {
			expect(modesFor(model)).toEqual([
				"Bypass [Medium]", "Bypass [High]", "Bypass [X-High]",
				"Standard [Medium]", "Standard [High]",
			]);
		}
		expect(modesFor("gpt-5.5")).toEqual([
			"Bypass [Medium]", "Bypass [High]",
			"Standard [Medium]", "Standard [High]",
		]);
	});

	it("configures every generated GPT-6.x and GPT-5.6 Codex mode with matching effort and permissions", () => {
		const codex = DEFAULT_AGENTS.find((a) => a.id === "builtin-codex")!;
		const generated = codex.configurations.filter((config) => /^codex-(6(?:\.[12])?|5\.6)-/.test(config.id));
		expect(generated.some((config) => config.model === "gpt-6-luna")).toBe(true);
		for (const config of generated) {
			const effort = config.modeLabel!.match(/\[([^\]]+)\]/)![1].toLowerCase().replace("x-high", "xhigh");
			expect(config.additionalArgs).toContain(`model_reasoning_effort="${effort}"`);
			if (config.modeLabel!.startsWith("Bypass")) {
				expect(config.additionalArgs).toContain("danger-full-access");
				expect(config.additionalArgs).not.toContain('default_permissions="dev3"');
			} else {
				expect(config.additionalArgs).toContain('default_permissions="dev3"');
				expect(config.additionalArgs).not.toContain("danger-full-access");
			}
		}
	});
});

// ---- Constants: DEFAULT_EXTERNAL_APPS ----

describe("DEFAULT_EXTERNAL_APPS", () => {
	it("includes PyCharm as a built-in external app", () => {
		expect(DEFAULT_EXTERNAL_APPS).toContainEqual({
			id: "pycharm",
			name: "PyCharm",
			macAppName: "PyCharm",
		});
	});
});

// ---- Constants: LABEL_COLORS ----

describe("LABEL_COLORS", () => {
	it("has 12 colors", () => {
		expect(LABEL_COLORS).toHaveLength(12);
	});

	it("all colors are valid hex format", () => {
		for (const color of LABEL_COLORS) {
			expect(color).toMatch(/^#[0-9a-fA-F]{6}$/);
		}
	});

	it("all colors are unique", () => {
		expect(new Set(LABEL_COLORS).size).toBe(LABEL_COLORS.length);
	});
});

// ---- formatStatus ----

describe("formatStatus", () => {
	it("humanizes hyphenated status slugs", () => {
		expect(formatStatus("in-progress")).toBe("In Progress");
		expect(formatStatus("review-by-user")).toBe("Review By User");
		expect(formatStatus("review-by-ai")).toBe("Review By Ai");
	});

	it("capitalizes single-word statuses", () => {
		expect(formatStatus("todo")).toBe("Todo");
		expect(formatStatus("completed")).toBe("Completed");
		expect(formatStatus("cancelled")).toBe("Cancelled");
	});
});

// ---- isBuiltinOpsProject / orderProjectsForDisplay ----

const proj = (over: Partial<Project>): Project => ({
	id: "p",
	name: "P",
	path: "/p",
	setupScript: "",
	devScript: "",
	cleanupScript: "",
	defaultBaseBranch: "main",
	createdAt: "2025-01-01T00:00:00Z",
	...over,
});

describe("isBuiltinOpsProject", () => {
	it("is true only for a virtual project flagged builtin", () => {
		expect(isBuiltinOpsProject(proj({ kind: "virtual", builtin: true }))).toBe(true);
	});

	it("is false for user-created virtual boards (builtin unset)", () => {
		expect(isBuiltinOpsProject(proj({ kind: "virtual" }))).toBe(false);
	});

	it("is false for a git project even if builtin somehow set", () => {
		expect(isBuiltinOpsProject(proj({ kind: "git", builtin: true }))).toBe(false);
		expect(isBuiltinOpsProject(proj({}))).toBe(false);
	});
});

describe("orderProjectsForDisplay", () => {
	it("pins the built-in Operations board first, preserving the rest of the order", () => {
		const a = proj({ id: "a" });
		const b = proj({ id: "b" });
		const ops = proj({ id: "ops", kind: "virtual", builtin: true });
		expect(orderProjectsForDisplay([a, b, ops]).map((p) => p.id)).toEqual(["ops", "a", "b"]);
		expect(orderProjectsForDisplay([a, ops, b]).map((p) => p.id)).toEqual(["ops", "a", "b"]);
	});

	it("returns the list unchanged when there is no built-in board", () => {
		const a = proj({ id: "a" });
		const v = proj({ id: "v", kind: "virtual" });
		const input = [a, v];
		expect(orderProjectsForDisplay(input)).toBe(input);
	});
});

describe("projectDisplayName", () => {
	it("renders the localized chrome for a built-in board still carrying its seeded name", () => {
		const ops = proj({ kind: "virtual", builtin: true, name: BUILTIN_OPS_BOARD_NAME });
		expect(projectDisplayName(ops, "[ Operations ]")).toBe("[ Operations ]");
	});

	it("lets a renamed built-in board show the user's own name", () => {
		const ops = proj({ kind: "virtual", builtin: true, name: "Chores" });
		expect(projectDisplayName(ops, "[ Operations ]")).toBe("Chores");
	});

	it("never substitutes chrome for an ordinary project, even one named Operations", () => {
		expect(projectDisplayName(proj({ name: "dev-3.0" }), "[ Operations ]")).toBe("dev-3.0");
		expect(projectDisplayName(proj({ name: BUILTIN_OPS_BOARD_NAME }), "[ Operations ]")).toBe(BUILTIN_OPS_BOARD_NAME);
	});
});

describe("normalizeProjectName", () => {
	it("trims a usable name", () => {
		expect(normalizeProjectName("  My repo  ")).toBe("My repo");
	});

	it("rejects blank input so a rename can never empty the board label", () => {
		expect(normalizeProjectName("")).toBeNull();
		expect(normalizeProjectName("   ")).toBeNull();
		expect(normalizeProjectName("\t\n")).toBeNull();
	});

	it("accepts the cap and rejects one character past it", () => {
		expect(normalizeProjectName("x".repeat(PROJECT_NAME_MAX_LENGTH))).toHaveLength(PROJECT_NAME_MAX_LENGTH);
		expect(normalizeProjectName("x".repeat(PROJECT_NAME_MAX_LENGTH + 1))).toBeNull();
	});
});

// ---- buildTaskDialogSubject ----

describe("buildTaskDialogSubject", () => {
	const LABEL_BUG: Label = { id: "l-bug", name: "Bug", color: "#ef4444" };
	const LABEL_FEAT: Label = { id: "l-feat", name: "Feature", color: "#84cc16" };

	const makeTask = (overrides?: Partial<Task>): Task =>
		({
			id: "task-1",
			seq: 42,
			projectId: "p1",
			title: "Fix the thing",
			description: "raw request",
			status: "review-by-user",
			baseBranch: "main",
			worktreePath: "/wt",
			branchName: "fix/thing",
			groupId: null,
			variantIndex: null,
			agentId: null,
			configId: null,
			createdAt: "",
			updatedAt: "",
			...overrides,
		}) as Task;

	const makeProject = (overrides?: Partial<Project>): Project =>
		({
			id: "p1",
			name: "dev-3.0",
			path: "/repo",
			setupScript: "",
			devScript: "",
			cleanupScript: "",
			defaultBaseBranch: "main",
			createdAt: "",
			...overrides,
		}) as Project;

	it("resolves seq, project name, priority, labels and overview", () => {
		const task = makeTask({
			priority: "P1",
			labelIds: ["l-feat", "l-bug"],
			overview: "agent overview",
		});
		const project = makeProject({ labels: [LABEL_BUG, LABEL_FEAT] });

		expect(buildTaskDialogSubject(task, project)).toEqual({
			seqLabel: "42",
			projectName: "dev-3.0",
			priority: "P1",
			// preserves the task's stored label ORDER (feat before bug), not project order
			labels: [LABEL_FEAT, LABEL_BUG],
			overview: "agent overview",
			keepsFolder: false,
			attachedRepo: null,
		});
	});

	it("says the folder is kept only for a task that shares a gitless project's folder", () => {
		const gitless = makeProject({ gitWorkflow: false });
		expect(buildTaskDialogSubject(makeTask(), gitless).keepsFolder).toBe(true);
		expect(buildTaskDialogSubject(makeTask({ ownWorktree: true }), gitless).keepsFolder).toBe(false);
	});

	it("flags a task whose attached repo lies in its own folder", () => {
		const virtual = makeProject({ kind: "virtual" });
		const inFolder = makeTask({ worktreePath: "/ops/s/ab/work", attachedRepo: "/ops/s/ab/work/wt" });
		expect(buildTaskDialogSubject(inFolder, virtual)).toMatchObject({ attachedRepoInFolder: true, attachedRepo: "/ops/s/ab/work/wt" });
		expect(buildTaskDialogSubject(makeTask({ worktreePath: "/ops/s/ab/work", attachedRepo: "/repo" }), virtual)).not.toHaveProperty("attachedRepoInFolder");
	});

	it("adds the variant suffix to the seq label", () => {
		const subject = buildTaskDialogSubject(makeTask({ variantIndex: 2 }), makeProject());
		expect(subject.seqLabel).toBe("42-2");
	});

	it("falls back to the default priority for legacy tasks", () => {
		const subject = buildTaskDialogSubject(makeTask({ priority: undefined }), makeProject());
		expect(subject.priority).toBe("P3");
	});

	it("prefers the user overview over the agent overview", () => {
		const subject = buildTaskDialogSubject(
			makeTask({ overview: "agent", userOverview: "user wins" }),
			makeProject(),
		);
		expect(subject.overview).toBe("user wins");
	});

	it("returns a null overview when neither overview is set", () => {
		const subject = buildTaskDialogSubject(makeTask(), makeProject());
		expect(subject.overview).toBeNull();
	});

	it("drops label ids that no longer exist on the project and yields [] when none", () => {
		const withStale = buildTaskDialogSubject(
			makeTask({ labelIds: ["l-bug", "l-ghost"] }),
			makeProject({ labels: [LABEL_BUG] }),
		);
		expect(withStale.labels).toEqual([LABEL_BUG]);

		const none = buildTaskDialogSubject(makeTask({ labelIds: [] }), makeProject());
		expect(none.labels).toEqual([]);
	});
});

describe("isLiftedCoordinator / isPinnedCoordinator", () => {
	const coord = (overrides: Partial<Task> = {}) => ({ taskType: "coordinator" as const, status: "in-progress" as const, ...overrides });

	it("pins only a live coordinator in an active column", () => {
		expect([isLiftedCoordinator(coord()), isPinnedCoordinator(coord())]).toEqual([true, true]);
	});

	it("lifts but does not pin a coordinator in todo or completed", () => {
		for (const status of ["todo", "completed"] as const) {
			expect([isLiftedCoordinator(coord({ status })), isPinnedCoordinator(coord({ status }))]).toEqual([true, false]);
		}
	});

	it("neither lifts nor pins a hibernated coordinator", () => {
		expect([isLiftedCoordinator(coord({ hibernated: true })), isPinnedCoordinator(coord({ hibernated: true }))]).toEqual([false, false]);
	});

	it("pins a disconnected coordinator although it loses the lift", () => {
		const dead = coord({ worktreePath: "/w", runtimeState: { runtime: "idle", updatedAt: 0 } });
		expect([isLiftedCoordinator(dead), isPinnedCoordinator(dead)]).toEqual([false, true]);
	});
});

describe("taskSortRank / compareTaskSortRank", () => {
	const t = (priority: Task["priority"], hibernated?: boolean) => ({ priority, hibernated });

	it("ranks a priority by its own digit", () => {
		expect(taskSortRank(t("P0"))).toBe(0);
		expect(taskSortRank(t("P4"))).toBe(4);
	});

	it("bands a task with no priority as the default P3", () => {
		expect(taskSortRank(t(undefined))).toBe(taskSortRank(t("P3")));
		expect(compareTaskSortRank(t(undefined), t("P3"))).toBe(0);
	});

	it("sinks a hibernated P0 below a live P4", () => {
		expect(compareTaskSortRank(t("P0", true), t("P4"))).toBeGreaterThan(0);
	});

	it("keeps hibernated tasks ordered among themselves by their own priority", () => {
		expect(compareTaskSortRank(t("P0", true), t("P1", true))).toBeLessThan(0);
		expect(compareTaskSortRank(t("P4", true), t("P0", true))).toBeGreaterThan(0);
	});

	it("treats a missing flag exactly like a live task", () => {
		expect(compareTaskSortRank(t("P2"), t("P2", false))).toBe(0);
	});

	it("still bands live tasks strictly by priority", () => {
		expect(compareTaskSortRank(t("P1"), t("P2"))).toBeLessThan(0);
	});

	// The lift Arseny asked for: the task you talk to in order to reach the others
	// must never be scrolled to, even past a fire.
	it("lifts a live coordinator above a live P0", () => {
		const coordinator = { priority: "P3" as const, taskType: "coordinator" as const };
		expect(compareTaskSortRank(coordinator, t("P0"))).toBeLessThan(0);
	});

	it("keeps several coordinators ordered among themselves by their own priority", () => {
		const co = (priority: Task["priority"]) => ({ priority, taskType: "coordinator" as const });
		expect(compareTaskSortRank(co("P1"), co("P2"))).toBeLessThan(0);
		expect(compareTaskSortRank(co("P4"), co("P0"))).toBeGreaterThan(0);
	});

	// A lift would advertise an agent that is not there.
	it("drops the lift while the coordinator is parked or its session died", () => {
		const hibernated = { priority: "P3" as const, taskType: "coordinator" as const, hibernated: true };
		expect(compareTaskSortRank(hibernated, t("P4"))).toBeGreaterThan(0);
		const disconnected = {
			priority: "P3" as const,
			taskType: "coordinator" as const,
			status: "in-progress" as const,
			worktreePath: "/wt",
			runtimeState: { runtime: "idle" as const, updatedAt: 1 },
		};
		expect(compareTaskSortRank(disconnected, t("P4"))).toBeGreaterThan(0);
	});
});

describe("task type", () => {
	it("recognises only known types, case-insensitively", () => {
		expect(normalizeTaskType("coordinator")).toBe("coordinator");
		expect(normalizeTaskType("  Coordinator ")).toBe("coordinator");
		expect(normalizeTaskType("pr-review")).toBe("pr-review");
		expect(normalizeTaskType("standard")).toBeNull();
		expect(normalizeTaskType("review")).toBeNull();
	});

	// The two stored types are deliberately not equally loud.
	it("gives a PR review none of the coordinator's powers", () => {
		expect(taskCompletesManually({ taskType: "pr-review" })).toBe(false);
		expect(compareTaskSortRank({ priority: "P3", taskType: "pr-review" }, { priority: "P0" }))
			.toBeGreaterThan(0);
	});

	it("says a coordinator completes by hand even with the flag unset", () => {
		expect(taskCompletesManually({ taskType: "coordinator" })).toBe(true);
		expect(taskCompletesManually({ taskType: "coordinator", manualCompletion: false })).toBe(true);
	});

	it("keeps cleanup completion manual without lifting its priority", () => {
		expect(normalizeTaskType(" Board-Cleanup ")).toBe("board-cleanup");
		expect(taskCompletesManually({ taskType: "board-cleanup", manualCompletion: false })).toBe(true);
		expect(compareTaskSortRank({ priority: "P3", taskType: "board-cleanup" }, { priority: "P0" })).toBeGreaterThan(0);
	});

	it("leaves an ordinary task's completion policy to its own flag", () => {
		expect(taskCompletesManually({})).toBe(false);
		expect(taskCompletesManually({ manualCompletion: true })).toBe(true);
	});
});

describe("preset prompt preambles", () => {
	const prompt = "You are the COORDINATOR.";

	it("round-trips a description carrying the user's own text", () => {
		const built = withPresetPrompt("do the thing", prompt);
		expect(built.startsWith(prompt)).toBe(true);
		expect(withoutPresetPrompt(built, prompt)).toBe("do the thing");
	});

	it("does not mistake the user's own divider for the boundary", () => {
		const built = withPresetPrompt("first\n\n---\n\nsecond", prompt);
		expect(withoutPresetPrompt(built, prompt)).toBe("first\n\n---\n\nsecond");
	});

	it("leaves a description that never carried the preamble untouched", () => {
		expect(withoutPresetPrompt("just my text", prompt)).toBe("just my text");
	});

	// The strip runs over text a human owns, so every one of these guards a
	// character of THEIR words, not the shape of our own output.
	it("returns everything after the preamble when the user deleted the divider", () => {
		expect(withoutPresetPrompt(`${prompt}\n\nmy words survive`, prompt)).toBe("\n\nmy words survive");
	});

	it("removes nothing at all when the preamble itself was hand-edited", () => {
		const edited = "You are the BOSS.\n\n---\n\nmy words";
		expect(withoutPresetPrompt(edited, prompt)).toBe(edited);
	});

	it("returns an empty string only when nothing followed the preamble", () => {
		expect(withoutPresetPrompt(prompt, prompt)).toBe("");
	});

	// Guards the repeated-conversion path in `dev3 task update --type`.
	it("stacks nothing when strip-then-build runs twice", () => {
		const once = withPresetPrompt(withoutPresetPrompt("mine", prompt), prompt);
		const twice = withPresetPrompt(withoutPresetPrompt(once, prompt), prompt);
		expect(twice).toBe(once);
	});
});

describe("isTaskDisconnected — a session that died with the app", () => {
	const dead = (over: Partial<Task> = {}): Partial<Task> => ({
		status: "in-progress",
		worktreePath: "/wt",
		runtimeState: { runtime: "idle", updatedAt: 1 },
		...over,
	});

	it("flags an active task whose worktree survived but whose runtime is idle", () => {
		expect(isTaskDisconnected(dead())).toBe(true);
	});

	it("leaves a running task alone", () => {
		expect(isTaskDisconnected(dead({ runtimeState: { runtime: "running", updatedAt: 1 } }))).toBe(false);
	});

	it("says nothing about a task whose runtime was never persisted", () => {
		expect(isTaskDisconnected(dead({ runtimeState: undefined }))).toBe(false);
	});

	it("never doubles up with hibernation, drafts, preparation or teardown", () => {
		expect(isTaskDisconnected(dead({ hibernated: true }))).toBe(false);
		expect(isTaskDisconnected(dead({ draft: true }))).toBe(false);
		expect(isTaskDisconnected(dead({ preparing: true }))).toBe(false);
		expect(isTaskDisconnected(dead({ shuttingDown: true }))).toBe(false);
	});

	it("ignores a task that is not in an active column, or has no worktree", () => {
		expect(isTaskDisconnected(dead({ status: "todo" }))).toBe(false);
		expect(isTaskDisconnected(dead({ status: "completed" }))).toBe(false);
		expect(isTaskDisconnected(dead({ worktreePath: null }))).toBe(false);
	});

	it("never calls a dev3 task disconnected, even after an older build's boot marked it idle", () => {
		expect(isTaskDisconnected(dead({ agentId: DEV3_AGENT_ID }))).toBe(false);
		expect(isTaskDisconnected(dead({ agentId: "builtin-claude" }))).toBe(true);
	});

	it("sinks a disconnected P0 below a live P4, but keeps it above hibernation", () => {
		const disconnectedP0 = dead({ priority: "P0" });
		expect(compareTaskSortRank(disconnectedP0, { priority: "P4" })).toBeGreaterThan(0);
		expect(compareTaskSortRank(disconnectedP0, { priority: "P0", hibernated: true })).toBeLessThan(0);
	});
});

describe("isTaskAgentExited / isTaskAgentless — a terminal that outlived its agent", () => {
	const exited = (over: Partial<Task> = {}): Partial<Task> => ({
		status: "in-progress",
		worktreePath: "/wt",
		runtimeState: { runtime: "running", updatedAt: 1 },
		agentExitedAt: "2026-11-13T10:00:00.000Z",
		...over,
	});

	it("flags a running task the probe marked", () => {
		expect(isTaskAgentExited(exited())).toBe(true);
		expect(isTaskAgentless(exited())).toBe(true);
		expect(isTaskDisconnected(exited())).toBe(false);
	});

	it("never counts a task whose dev3 chat is primary as agentless, whatever its terminal did", () => {
		expect(isTaskAgentless(exited({ primaryChatId: "c1" }))).toBe(false);
		const gone = exited({ agentExitedAt: undefined, runtimeState: { runtime: "idle", updatedAt: 1 } });
		expect(isTaskAgentless(gone)).toBe(true);
		expect(isTaskAgentless({ ...gone, primaryChatId: "c1" })).toBe(false);
		expect(isTaskWorking({ ...gone, primaryChatId: "c1" })).toBe(true);
	});

	it("leaves a task with a live agent (no mark) alone", () => {
		expect(isTaskAgentExited(exited({ agentExitedAt: undefined }))).toBe(false);
		expect(isTaskAgentless(exited({ agentExitedAt: undefined }))).toBe(false);
	});

	it("never marks a parked, unlaunched or finished task", () => {
		for (const over of [{ hibernated: true }, { draft: true }, { preparing: true }, { shuttingDown: true }, { status: "todo" as const }, { status: "completed" as const }, { worktreePath: null }]) {
			expect(isTaskAgentExited(exited(over))).toBe(false);
			expect(isTaskAgentless(exited(over))).toBe(false);
		}
	});

	it("reads an idle runtime as disconnected, not as an exited agent", () => {
		const idle = exited({ runtimeState: { runtime: "idle", updatedAt: 1 } });
		expect(isTaskAgentExited(idle)).toBe(false);
		expect(isTaskDisconnected(idle)).toBe(true);
		expect(isTaskAgentless(idle)).toBe(true);
	});

	it("sinks an agent-exited P0 below a live P4, like a disconnected one", () => {
		expect(compareTaskSortRank(exited({ priority: "P0" }), { priority: "P4" })).toBeGreaterThan(0);
		expect(taskAgentSessionLooksLive(exited())).toBe(false);
	});
});

describe("taskAgentSessionLooksLive — is there an agent that would miss a description edit", () => {
	const live = (over: Partial<Task> = {}): Partial<Task> => ({
		status: "in-progress",
		worktreePath: "/wt",
		runtimeState: { runtime: "running", updatedAt: 1 },
		...over,
	});

	it("is true for a task running in an active column", () => {
		expect(taskAgentSessionLooksLive(live())).toBe(true);
		expect(taskAgentSessionLooksLive(live({ status: "review-by-user" }))).toBe(true);
	});

	it("says nothing is live before the launch that will read the description", () => {
		expect(taskAgentSessionLooksLive(live({ status: "todo" }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ worktreePath: null }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ draft: true }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ preparing: true }))).toBe(false);
	});

	it("says nothing is live once the session is gone", () => {
		expect(taskAgentSessionLooksLive(live({ hibernated: true }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ shuttingDown: true }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ status: "completed" }))).toBe(false);
		expect(taskAgentSessionLooksLive(live({ runtimeState: { runtime: "idle", updatedAt: 1 } }))).toBe(false);
	});

	it("treats a task whose runtime was never persisted as live, same as the sort bands do", () => {
		expect(taskAgentSessionLooksLive(live({ runtimeState: undefined }))).toBe(true);
	});
});

// ---- Space helpers ----

const sp = (id: string, projectIds: string[], over?: Partial<Space>): Space => ({
	id,
	name: id,
	parentId: null,
	projectIds,
	createdAt: 1,
	...over,
});

describe("orderSpaces", () => {
	it("follows the order array, appends unknown ids, drops deleted", () => {
		const a = sp("sp_a", []);
		const b = sp("sp_b", []);
		const c = sp("sp_c", [], { deleted: true });
		expect(orderSpaces([a, b, c], ["sp_b"]).map((s) => s.id)).toEqual(["sp_b", "sp_a"]);
	});

	it("ignores order entries that reference no active space", () => {
		const a = sp("sp_a", []);
		expect(orderSpaces([a], ["sp_ghost", "sp_a"]).map((s) => s.id)).toEqual(["sp_a"]);
	});
});

describe("spacesOfProject", () => {
	it("returns every non-deleted space containing the id, in input order", () => {
		const a = sp("sp_a", ["p1"]);
		const b = sp("sp_b", ["p1", "p2"]);
		const c = sp("sp_c", ["p1"], { deleted: true });
		expect(spacesOfProject([a, b, c], "p1").map((s) => s.id)).toEqual(["sp_a", "sp_b"]);
		expect(spacesOfProject([a, b], "p9")).toEqual([]);
	});
});

describe("isSpaceSensitive", () => {
	it("is true when any member is sensitive, false otherwise", () => {
		expect(isSpaceSensitive(sp("sp_a", ["p1", "p2"]), new Set(["p2"]))).toBe(true);
		expect(isSpaceSensitive(sp("sp_a", ["p1"]), new Set(["p9"]))).toBe(false);
	});

	// The client's own name is the secret even when no single project of theirs
	// is marked, so the space carries its own flag.
	it("is true from the space's own flag, with no sensitive member at all", () => {
		expect(isSpaceSensitive({ ...sp("sp_a", ["p1"]), sensitive: true }, new Set())).toBe(true);
	});
});

describe("isTaskWorking — an agent is working on the task right now", () => {
	const working = (over: Partial<Task> = {}): Partial<Task> => ({
		status: "in-progress",
		worktreePath: "/wt",
		runtimeState: { runtime: "running", updatedAt: 1 },
		...over,
	});

	it("is true for a live agent in a working column", () => {
		expect(isTaskWorking(working())).toBe(true);
		expect(isTaskWorking(working({ status: "review-by-ai" }))).toBe(true);
	});

	it("is false for a hibernated task still stored in a working column", () => {
		expect(isTaskWorking(working({ hibernated: true }))).toBe(false);
		expect(isTaskWorking(working({ status: "review-by-ai", hibernated: true }))).toBe(false);
	});

	it("is false while the task is shutting down", () => {
		expect(isTaskWorking(working({ shuttingDown: true }))).toBe(false);
	});

	it("is false when the agent exited or the terminal disconnected", () => {
		expect(isTaskWorking(working({ agentExitedAt: "2026-11-13T10:00:00.000Z" }))).toBe(false);
		expect(isTaskWorking(working({ runtimeState: { runtime: "idle", updatedAt: 1 } }))).toBe(false);
	});

	it("is false for a draft and for a waiting, review or finished status", () => {
		expect(isTaskWorking(working({ draft: true }))).toBe(false);
		for (const status of ["todo", "user-questions", "review-by-user", "review-by-colleague", "completed", "cancelled"] as const) {
			expect(isTaskWorking(working({ status }))).toBe(false);
		}
	});
});
