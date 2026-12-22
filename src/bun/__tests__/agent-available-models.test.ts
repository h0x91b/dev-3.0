import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock spawn before importing the module under test: resolveModelAvailability
// spawns the agent CLI, and the test drives its stdout/exit code.
vi.mock("../spawn", () => ({
	spawn: vi.fn(),
	spawnSync: vi.fn(),
}));

// The Codex account env resolution does real fs/registry reads; stub it so the
// test controls which CODEX_HOME each account maps to.
vi.mock("../agent-accounts", () => ({
	getActiveCodexSessionEnv: vi.fn(async () => ({})),
	getActiveAgySessionEnv: vi.fn(async () => ({})),
	claudeLoginStateFile: vi.fn(() => null),
	isClaudeBackendKey: vi.fn((key: string) => ["ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_USE_BEDROCK"].includes(key)),
}));
// Auto as the default account routes a launch with no pick; the test flips it.
vi.mock("../account-router", () => ({ isAutoAccountDefault: vi.fn(async () => false) }));

// The probe resolves the launch binary via these; stub them so no settings file
// or the heavy agents module is loaded, and the binary passes through unchanged.
vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ agentBinaryPaths: {}, agentCustomBinaryPaths: {} })),
}));
vi.mock("../agents", () => ({
	applyBinaryPathOverride: vi.fn((agent: CodingAgent) => agent),
	getCodexVersionCached: vi.fn(async () => null),
	isClaudeCommand: vi.fn((cmd: string, family?: string) => (family ? family === "claude" : cmd === "claude")),
}));
// Which binary a launch execs is resolved against the real PATH; pin it.
vi.mock("../agent-launch-availability", () => ({
	launchBinaryFor: vi.fn((_agentId: string, baseCmd: string) => `/resolved/${baseCmd}`),
}));
// The Codex auth gate asks the shared sign-in rule about one home; drive it.
vi.mock("../harness-readiness", () => ({ codexHomeSignedIn: vi.fn(() => true) }));

import { resolveModelAvailability, clearAvailableModelsCache } from "../agent-available-models";
import { codexAdapter } from "../../shared/agent-adapters/codex";
import { cursorAdapter } from "../../shared/agent-adapters/cursor";
import { spawn } from "../spawn";
import { claudeLoginStateFile, getActiveAgySessionEnv, getActiveCodexSessionEnv } from "../agent-accounts";
import { isAutoAccountDefault } from "../account-router";
import { mkdtempSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ENV_UNSET } from "../../shared/agent-accounts";
import { applyBinaryPathOverride, getCodexVersionCached } from "../agents";
import { codexHomeSignedIn } from "../harness-readiness";
import { DEFAULT_AGENTS, type CodingAgent } from "../../shared/types";

const mockSpawn = spawn as unknown as ReturnType<typeof vi.fn>;
const mockCodexSessionEnv = getActiveCodexSessionEnv as unknown as ReturnType<typeof vi.fn>;
const mockAgySessionEnv = getActiveAgySessionEnv as unknown as ReturnType<typeof vi.fn>;
const mockApplyBinaryPathOverride = applyBinaryPathOverride as unknown as ReturnType<typeof vi.fn>;
const mockCodexHomeSignedIn = codexHomeSignedIn as unknown as ReturnType<typeof vi.fn>;
const mockCodexVersion = getCodexVersionCached as unknown as ReturnType<typeof vi.fn>;
const mockClaudeLoginStateFile = claudeLoginStateFile as unknown as ReturnType<typeof vi.fn>;
const mockAutoDefault = isAutoAccountDefault as unknown as ReturnType<typeof vi.fn>;

/** A `.claude.json` on disk with Claude Code's model access cache, as 2.1.355 writes it. */
function claudeJsonWith(access: Record<string, boolean>): string {
	const file = join(mkdtempSync(join(tmpdir(), "claude-access-")), ".claude.json");
	const modelAccessCache = Object.entries(access).map(([apiName, entitled]) => ({ apiName, entitled }));
	writeFileSync(file, JSON.stringify({ oauthAccount: { emailAddress: "x@example.com" }, modelAccessCache }));
	return file;
}

const ENTERPRISE = { "claude-opus-5-6": false, "claude-sonnet-5-6": false, "claude-opus-5-5": true, "claude-sonnet-5-5": true };

function claudeAgent(configurations: CodingAgent["configurations"], extra: Partial<CodingAgent> = {}): CodingAgent {
	return { id: "builtin-claude", name: "Claude", baseCommand: "claude", configurations, ...extra };
}

/** A fake Bun subprocess whose stdout is a fixed string. */
function fakeProc(stdout: string, exitCode = 0) {
	return { stdout, exited: Promise.resolve(exitCode), kill: vi.fn() };
}

function codexAgent(models: string[]): CodingAgent {
	return {
		id: "builtin-codex",
		name: "Codex",
		baseCommand: "codex",
		configurations: models.map((model, i) => ({ id: `c${i}`, name: model, model })),
	};
}

const CODEX_DUMP = JSON.stringify({
	models: [
		{ slug: "gpt-6-astra", visibility: "list", supported_in_api: true },
		{ slug: "gpt-5.6-sol", visibility: "list", supported_in_api: true },
		{ slug: "gpt-5.4", visibility: "hide", supported_in_api: true },
		{ slug: "gpt-api-only", visibility: "list", supported_in_api: false },
	],
});

beforeEach(() => {
	vi.clearAllMocks();
	clearAvailableModelsCache();
	mockCodexSessionEnv.mockResolvedValue({});
	mockAgySessionEnv.mockResolvedValue({});
	mockApplyBinaryPathOverride.mockImplementation((agent: CodingAgent) => agent);
	mockCodexHomeSignedIn.mockReturnValue(true); // codex home is logged in by default
	mockClaudeLoginStateFile.mockReset().mockReturnValue(null);
	mockAutoDefault.mockResolvedValue(false);
	delete process.env.OPENAI_API_KEY;
});

describe("codex modelListProbe.parse", () => {
	const parse = codexAdapter.modelListProbe!.parse;

	it("keeps only listed, API-supported slugs, null on a broken dump, with no normalize", () => {
		// keeps only visibility=list AND supported_in_api slugs
		expect(parse(CODEX_DUMP), "keeps only visibility=list AND supported_in_api slugs").toEqual(["gpt-6-astra", "gpt-5.6-sol"]);

		// returns null on non-JSON so a broken dump filters nothing
		expect(parse("not json"), "returns null on non-JSON so a broken dump filters nothing").toBeNull();

		// returns null when there is no models array
		expect(parse(JSON.stringify({ foo: 1 })), "returns null when there is no models array").toBeNull();

		// has no normalize — Codex compares on the exact base slug
		expect(codexAdapter.modelListProbe!.normalize, "has no normalize — Codex compares on the exact base slug").toBeUndefined();
	});

});

describe("cursor modelListProbe", () => {
	const probe = cursorAdapter.modelListProbe!;

	it("parses `slug - Display Name` rows past the header and ANSI escapes, normalizing to the base family", () => {
		// parses `slug - Display Name` rows and skips the header
		const out = "Available models\n\nauto - Auto (default)\ngpt-5.6-sol-high - GPT-5.6 Sol 1M High\n";
		expect(probe.parse(out), "parses `slug - Display Name` rows and skips the header").toEqual(["auto", "gpt-5.6-sol-high"]);

		// normalize folds effort/speed suffixes to the base family
		const n = probe.normalize!;
		expect(n("gpt-5.6-sol-xhigh"), "normalize folds effort/speed suffixes to the base family").toBe("gpt-5.6-sol");
		expect(n("gpt-5.6-sol-high"), "normalize folds effort/speed suffixes to the base family").toBe("gpt-5.6-sol");
		expect(n("cursor-grok-4.6-high-fast"), "normalize folds effort/speed suffixes to the base family").toBe("cursor-grok-4.6");
		expect(n("claude-opus-5-thinking-high"), "normalize folds effort/speed suffixes to the base family").toBe("claude-opus-5");
		// A slug with no effort suffix is left whole.
		expect(n("composer-2.5"), "normalize folds effort/speed suffixes to the base family").toBe("composer-2.5");

		// strips ANSI escapes the real CLI emits on stdout
		// cursor-agent clears the line / moves the cursor and colours rows even when
		// piped; the slug must survive that.
		const out2 = "\u001B[2K\u001B[GAvailable models\n\n\u001B[1mauto\u001B[0m - Auto\n\u001B[32mgpt-5.6-sol-high\u001B[0m - GPT-5.6 Sol\n";
		expect(probe.parse(out2), "strips ANSI escapes the real CLI emits on stdout").toEqual(["auto", "gpt-5.6-sol-high"]);
	});

});

describe("resolveModelAvailability", () => {
	it("flags Codex preset models the account cannot select", async () => {
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const agent = codexAgent(["gpt-6-astra", "gpt-6-sol", "gpt-5.6-sol"]);
		const result = await resolveModelAvailability(agent);
		expect(result).toEqual({ status: "resolved", unavailable: ["gpt-6-sol"] });
	});

	it("returns unknown and probes nothing when the custom executable is broken", async () => {
		mockApplyBinaryPathOverride.mockImplementation(() => {
			throw new Error("Custom executable for agent \"Codex\" not found or not executable: /gone");
		});
		const result = await resolveModelAvailability(codexAgent(["gpt-6-astra"]));
		expect(result).toEqual({ status: "unknown" });
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	it("treats a Cursor xhigh preset as available when the base family is listed", async () => {
		// The account lists gpt-5.6-sol-high (not -xhigh); base-family match keeps the
		// dev3 preset gpt-5.6-sol-xhigh available, and flags an absent family.
		mockSpawn.mockReturnValue(fakeProc("Available models\n\ngpt-5.6-sol-high - GPT-5.6 Sol\n"));
		const agent: CodingAgent = {
			id: "builtin-cursor",
			name: "Cursor",
			baseCommand: "agent",
			configurations: [
				{ id: "a", name: "sol", model: "gpt-5.6-sol-xhigh" },
				{ id: "b", name: "grok", model: "cursor-grok-4.6-high-fast" },
			],
		};
		const result = await resolveModelAvailability(agent);
		expect(result).toEqual({ status: "resolved", unavailable: ["cursor-grok-4.6-high-fast"] });
	});

	it("returns unknown for an empty catalog, a non-zero exit, or a CLI with no model-list command", async () => {
		// returns unknown for an empty catalog rather than flagging everything
		mockSpawn.mockReturnValue(fakeProc(JSON.stringify({ models: [] })));
		const result = await resolveModelAvailability(codexAgent(["gpt-6-sol"]));
		expect(result, "returns unknown for an empty catalog rather than flagging everything").toEqual({ status: "unknown" });

		// returns unknown on a non-zero exit
		mockSpawn.mockReturnValue(fakeProc("", 1));
		const result2 = await resolveModelAvailability(codexAgent(["gpt-6-sol"]));
		expect(result2, "returns unknown on a non-zero exit").toEqual({ status: "unknown" });

		// returns unknown for an agent whose CLI has no model-list command
		mockSpawn.mockClear();
		const agent: CodingAgent = {
			id: "builtin-gemini",
			name: "Gemini",
			baseCommand: "gemini",
			configurations: [{ id: "g", name: "pro", model: "gemini-3.1-pro-preview" }],
		};
		const result3 = await resolveModelAvailability(agent);
		expect(result3, "returns unknown for an agent whose CLI has no model-list command").toEqual({ status: "unknown" });
		expect(mockSpawn, "returns unknown for an agent whose CLI has no model-list command").not.toHaveBeenCalled();
	});

	it("returns unknown for Claude when no login file answers, without spawning anything", async () => {
		const claude = claudeAgent([{ id: "o56", name: "Opus 5.6", model: "claude-opus-5-6[1m]" }]);
		expect(await resolveModelAvailability(claude)).toEqual({ status: "unknown" });
		expect(mockSpawn).not.toHaveBeenCalled();
		expect(mockCodexVersion).not.toHaveBeenCalled();
	});

	it("flags exactly the real Claude presets the account's org does not allow, on the base id", async () => {
		mockClaudeLoginStateFile.mockReturnValue(claudeJsonWith(ENTERPRISE));
		const real = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude")!;
		const result = await resolveModelAvailability(real, { accountId: "enterprise" });
		expect(mockClaudeLoginStateFile).toHaveBeenCalledWith("enterprise");
		expect(result).toEqual({
			status: "resolved",
			unavailable: ["claude-opus-5-6[1m]", "claude-sonnet-5-6"],
			notEntitled: ["claude-opus-5-6[1m]", "claude-sonnet-5-6"],
		});
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	it("never flags a model string another preset launches on its own login or backend", async () => {
		mockClaudeLoginStateFile.mockReturnValue(claudeJsonWith(ENTERPRISE));
		const claude = claudeAgent([
			{ id: "acct", name: "account", model: "claude-opus-5-6[1m]" },
			{ id: "key", name: "api key", model: "claude-opus-5-6[1m]", envVars: { ANTHROPIC_API_KEY: "sk-x" } },
			{ id: "s", name: "sonnet", model: "claude-sonnet-5-6" },
			{ id: "dir", name: "own dir", model: "claude-sonnet-5-6", envVars: { CLAUDE_CONFIG_DIR: "/elsewhere" } },
		]);
		expect(await resolveModelAvailability(claude)).toEqual({ status: "resolved", unavailable: [], notEntitled: [] });
	});

	it("judges nothing for Claude under Auto, a third-party backend, or a missing, garbled or unlaunchable login", async () => {
		const presets = [{ id: "o56", name: "Opus 5.6", model: "claude-opus-5-6[1m]" }];
		mockClaudeLoginStateFile.mockReturnValue(claudeJsonWith(ENTERPRISE));
		expect(await resolveModelAvailability(claudeAgent(presets), { accountId: "auto" }), "Auto picked").toEqual({ status: "unknown" });
		mockAutoDefault.mockResolvedValueOnce(true);
		expect(await resolveModelAvailability(claudeAgent(presets)), "Auto is the default account").toEqual({ status: "unknown" });
		expect(await resolveModelAvailability(claudeAgent(presets, { llmProvider: "bedrock" })), "Bedrock").toEqual({ status: "unknown" });

		const garbled = join(mkdtempSync(join(tmpdir(), "claude-access-")), ".claude.json");
		writeFileSync(garbled, "{ not json");
		mockClaudeLoginStateFile.mockReturnValue(garbled);
		expect(await resolveModelAvailability(claudeAgent(presets)), "garbled file").toEqual({ status: "unknown" });
		mockClaudeLoginStateFile.mockReturnValue(join(tmpdir(), "no-such-dir-claude", ".claude.json"));
		expect(await resolveModelAvailability(claudeAgent(presets)), "missing file").toEqual({ status: "unknown" });
		mockClaudeLoginStateFile.mockImplementation(() => {
			throw new Error('Claude account "me@example.com" is not signed in');
		});
		expect(await resolveModelAvailability(claudeAgent(presets)), "account cannot launch").toEqual({ status: "unknown" });
	});

	it("exempts routed presets (model roles) from the filter", async () => {
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const agent: CodingAgent = {
			id: "builtin-codex",
			name: "Codex",
			baseCommand: "codex",
			configurations: [
				{ id: "routed", name: "routed", model: "some-routed-model", modelRoles: { main: "x" } },
				{ id: "dead", name: "dead", model: "gpt-6-sol" },
			],
		};
		const result = await resolveModelAvailability(agent);
		expect(result).toEqual({ status: "resolved", unavailable: ["gpt-6-sol"] });
	});

	it("probes each account separately, against its own CODEX_HOME catalog", async () => {
		// Enterprise home lacks gpt-6-sol; personal home has it. The same preset must
		// be flagged under one account and allowed under the other.
		mockCodexSessionEnv.mockImplementation(async (id: string | null | undefined) =>
			id === "enterprise" ? { CODEX_HOME: "/homes/ent" } : { CODEX_HOME: "/homes/personal" },
		);
		const ENT = JSON.stringify({ models: [{ slug: "gpt-6-astra", visibility: "list", supported_in_api: true }] });
		const PERSONAL = JSON.stringify({
			models: [
				{ slug: "gpt-6-astra", visibility: "list", supported_in_api: true },
				{ slug: "gpt-6-sol", visibility: "list", supported_in_api: true },
			],
		});
		mockSpawn.mockImplementation((_cmd: string[], opts: { env?: Record<string, string> }) =>
			fakeProc(opts?.env?.CODEX_HOME === "/homes/ent" ? ENT : PERSONAL),
		);
		const agent = codexAgent(["gpt-6-astra", "gpt-6-sol"]);

		const ent = await resolveModelAvailability(agent, { accountId: "enterprise" });
		const personal = await resolveModelAvailability(agent, { accountId: "personal" });

		expect(ent).toEqual({ status: "resolved", unavailable: ["gpt-6-sol"] });
		expect(personal).toEqual({ status: "resolved", unavailable: [] });
		// Two distinct accounts → two real probes (cache keyed on CODEX_HOME).
		expect(mockSpawn).toHaveBeenCalledTimes(2);
		expect(mockSpawn.mock.calls[0][1].env).toEqual({ CODEX_HOME: "/homes/ent" });
		expect(mockSpawn.mock.calls[1][1].env).toEqual({ CODEX_HOME: "/homes/personal" });
	});

	it("passes the account's extra env to the probe", async () => {
		mockCodexSessionEnv.mockResolvedValue({ CODEX_HOME: "/homes/a", MY_VAR: "1" });
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		await resolveModelAvailability(codexAgent(["gpt-6-astra"]), { accountId: "a" });
		expect(mockSpawn.mock.calls[0][1].env).toEqual({ CODEX_HOME: "/homes/a", MY_VAR: "1" });
	});

	it("lets the default preset's own value of a key win over the account's", async () => {
		mockCodexSessionEnv.mockResolvedValue({ CODEX_HOME: "/homes/a", MY_VAR: "account", OTHER_VAR: "account" });
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const agent: CodingAgent = {
			id: "builtin-codex",
			name: "Codex",
			baseCommand: "codex",
			defaultConfigId: "p",
			configurations: [{ id: "p", name: "p", model: "gpt-6-astra", envVars: { MY_VAR: "preset" } }],
		};
		await resolveModelAvailability(agent, { accountId: "a" });
		expect(mockSpawn.mock.calls[0][1].env).toEqual({ CODEX_HOME: "/homes/a", MY_VAR: "preset", OTHER_VAR: "account" });
	});

	it("honors an explicit CODEX_HOME on the default preset over the account", async () => {
		mockCodexSessionEnv.mockResolvedValue({ CODEX_HOME: "/homes/account" });
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const agent: CodingAgent = {
			id: "builtin-codex",
			name: "Codex",
			baseCommand: "codex",
			defaultConfigId: "pinned",
			configurations: [{ id: "pinned", name: "pinned", model: "gpt-6-astra", envVars: { CODEX_HOME: "/homes/pinned" } }],
		};
		await resolveModelAvailability(agent, { accountId: "account" });
		expect(mockSpawn.mock.calls[0][1].env).toEqual({ CODEX_HOME: "/homes/pinned" });
		expect(mockCodexSessionEnv).not.toHaveBeenCalled();
	});

	it("returns unknown without probing when the Codex home is logged out", async () => {
		// Logged out: no auth.json and no API key. A logged-out `codex debug models`
		// still prints its bundled catalog, which must not be trusted as the account.
		mockCodexHomeSignedIn.mockReturnValue(false);
		mockCodexSessionEnv.mockResolvedValue({ CODEX_HOME: "/homes/ent" });
		const result = await resolveModelAvailability(codexAgent(["gpt-6-sol"]), { accountId: "ent" });
		expect(result).toEqual({ status: "unknown" });
		expect(mockCodexHomeSignedIn).toHaveBeenCalledWith("/homes/ent");
		expect(mockSpawn).not.toHaveBeenCalled();
	});

	it("treats an API key on the default preset as signed in", async () => {
		mockCodexHomeSignedIn.mockReturnValue(false);
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const agent: CodingAgent = {
			id: "builtin-codex",
			name: "Codex",
			baseCommand: "codex",
			configurations: [{ id: "k", name: "k", model: "gpt-6-sol", envVars: { OPENAI_API_KEY: "sk-x" } }],
		};
		expect(await resolveModelAvailability(agent)).toEqual({ status: "resolved", unavailable: ["gpt-6-sol"] });
	});

	it("probes the user's custom binary path from settings", async () => {
		mockApplyBinaryPathOverride.mockImplementation((agent: CodingAgent) => ({
			...agent,
			baseCommand: "/custom/bin/codex",
			agentFamily: "codex",
		}));
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const result = await resolveModelAvailability(codexAgent(["gpt-6-sol"]));
		expect(mockSpawn.mock.calls[0][0]).toEqual(["/custom/bin/codex", "debug", "models"]);
		expect(result).toEqual({ status: "resolved", unavailable: ["gpt-6-sol"] });
	});

	it("does not judge a preset that launches a different binary than the probed one", async () => {
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const agent: CodingAgent = {
			id: "builtin-codex",
			name: "Codex",
			baseCommand: "codex",
			defaultConfigId: "plain",
			configurations: [
				{ id: "plain", name: "plain", model: "gpt-6-sol" },
				{ id: "other", name: "other", model: "gpt-7-preview", baseCommandOverride: "/opt/beta/codex" },
			],
		};
		const result = await resolveModelAvailability(agent);
		expect(mockSpawn.mock.calls[0][0]).toEqual(["codex", "debug", "models"]);
		expect(result).toEqual({ status: "resolved", unavailable: ["gpt-6-sol"] });
	});

	it("probes the launch binary: the default preset's baseCommandOverride", async () => {
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const agent: CodingAgent = {
			id: "builtin-codex",
			name: "Codex",
			baseCommand: "codex",
			defaultConfigId: "custom",
			configurations: [{ id: "custom", name: "custom", model: "gpt-6-astra", baseCommandOverride: "/opt/my/codex" }],
		};
		await resolveModelAvailability(agent);
		expect(mockApplyBinaryPathOverride).toHaveBeenCalledWith(agent, {}, {});
		expect(mockSpawn.mock.calls[0][0]).toEqual(["/opt/my/codex", "debug", "models"]);
	});

	it("names a known CLI floor the probed binary misses, and stays neutral otherwise (#2515)", async () => {
		// An old Codex omits models a newer one lists for the same login, so absence
		// alone must not read as a plan restriction. gpt-6-astra has a known floor
		// (0.153.1); gpt-6.2-sol has none, so it stays a plain "not listed".
		const OLD = JSON.stringify({ models: [{ slug: "gpt-5.6-sol", visibility: "list", supported_in_api: true }] });
		mockSpawn.mockReturnValue(fakeProc(OLD));
		mockCodexVersion.mockResolvedValue("codex-cli 0.152.0\n");
		const result = await resolveModelAvailability(codexAgent(["gpt-6-astra", "gpt-6.2-sol", "gpt-5.6-sol"]));
		expect(result).toEqual({
			status: "resolved",
			unavailable: ["gpt-6-astra", "gpt-6.2-sol"],
			cliTooOld: { "gpt-6-astra": { installed: "0.152.0", required: "0.153.1" } },
		});
		// The shared probe the launch gate uses, for the binary a launch execs.
		expect(mockCodexVersion).toHaveBeenCalledWith("/resolved/codex");
	});

	it("skips the version probe when no flagged model has a known CLI floor", async () => {
		mockSpawn.mockReturnValue(fakeProc(CODEX_DUMP));
		const result = await resolveModelAvailability(codexAgent(["gpt-6.2-sol"]));
		expect(result).toEqual({ status: "resolved", unavailable: ["gpt-6.2-sol"] });
		expect(result.status === "resolved" && result.cliTooOld).toBeUndefined();
		expect(mockCodexVersion).not.toHaveBeenCalled();
	});
});

describe("agy model listing runs under the launch's account env", () => {
	const AGY_OUT = "gemini-3-pro  Gemini 3 Pro\nclaude-sonnet-4  Claude Sonnet 4\n";

	function agyAgent(models: string[], envVars?: Record<string, string>): CodingAgent {
		return {
			id: "builtin-agy",
			name: "Antigravity",
			baseCommand: "agy",
			defaultConfigId: "p0",
			configurations: models.map((model, i) => ({ id: `p${i}`, name: model, model, ...(envVars ? { envVars } : {}) })),
		};
	}

	it("passes the managed account's HOME and markers to `agy models`, dropping unset markers", async () => {
		mockAgySessionEnv.mockResolvedValue({
			HOME: "/acc/a/home",
			AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
			DEV3_AGY_ACCOUNT_LOGIN: ENV_UNSET,
		});
		mockSpawn.mockReturnValue(fakeProc(AGY_OUT));
		const result = await resolveModelAvailability(agyAgent(["gemini-3-pro", "gone-model"]), { accountId: "a" });
		expect(mockAgySessionEnv).toHaveBeenCalledWith("a");
		expect(mockSpawn.mock.calls[0][0]).toEqual(["agy", "models"]);
		expect(mockSpawn.mock.calls[0][1].env).toEqual({ HOME: "/acc/a/home", AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" });
		expect(result).toEqual({ status: "resolved", unavailable: ["gone-model"] });
	});

	it("keeps the system login untouched: no env for the probe", async () => {
		mockAgySessionEnv.mockResolvedValue({ HOME: ENV_UNSET, DEV3_AGY_ACCOUNT_DIR: ENV_UNSET });
		mockSpawn.mockReturnValue(fakeProc(AGY_OUT));
		await resolveModelAvailability(agyAgent(["gemini-3-pro"]), { accountId: null });
		expect(mockSpawn.mock.calls[0][1].env).toBeUndefined();
	});

	it("probes each account separately", async () => {
		mockAgySessionEnv.mockImplementation(async (id: string | null | undefined) => ({ HOME: `/acc/${id}/home` }));
		mockSpawn.mockImplementation((_cmd: string[], opts: { env?: Record<string, string> }) =>
			fakeProc(opts?.env?.HOME === "/acc/b/home" ? "gemini-3-pro  G\n" : AGY_OUT),
		);
		const agent = agyAgent(["claude-sonnet-4"]);
		const a = await resolveModelAvailability(agent, { accountId: "a" });
		const b = await resolveModelAvailability(agent, { accountId: "b" });
		expect(a).toEqual({ status: "resolved", unavailable: [] });
		expect(b).toEqual({ status: "resolved", unavailable: ["claude-sonnet-4"] });
		expect(mockSpawn).toHaveBeenCalledTimes(2);
	});

	it("honors a preset HOME as a pin over the account", async () => {
		mockAgySessionEnv.mockResolvedValue({ HOME: "/acc/a/home" });
		mockSpawn.mockReturnValue(fakeProc(AGY_OUT));
		await resolveModelAvailability(agyAgent(["gemini-3-pro"], { HOME: "/pinned" }), { accountId: "a" });
		expect(mockSpawn.mock.calls[0][1].env).toEqual({ HOME: "/pinned" });
		expect(mockAgySessionEnv).not.toHaveBeenCalled();
	});
});
