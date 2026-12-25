import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodingAgent } from "../../shared/types";
import { DEFAULT_AGENTS } from "../../shared/types";

const { TEST_HOME, AGENTS_FILE } = vi.hoisted(() => {
	const home = `${process.env.DEV3_TEST_ROOT}/agents-persistence`;
	return { TEST_HOME: home, AGENTS_FILE: `${home}/agents.json` };
});

vi.mock("../paths", () => ({ DEV3_HOME: TEST_HOME }));
vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ agentsLayoutRevision: 10 })),
	saveSettings: vi.fn(async () => undefined),
}));

import { AGENTS_LAYOUT_REVISION, getAllAgents, saveAllAgents } from "../agents";
import { loadSettings, saveSettings } from "../settings";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";

beforeEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
	mkdirSync(TEST_HOME, { recursive: true });
});

afterEach(() => {
	rmSync(TEST_HOME, { recursive: true, force: true });
});

describe("getAllAgents persistence", () => {
	it("round-trips the OpenCode protocol on the agent, shared by all presets", async () => {
		const opencode = DEFAULT_AGENTS.find((agent) => agent.id === "builtin-opencode")!;
		const agents: CodingAgent[] = [{
			...opencode,
			opencodeProtocol: "v2",
			configurations: [
				{ id: "preset-one", name: "Preset one" },
				{ id: "preset-two", name: "Preset two" },
			],
		}];

		await saveAllAgents(agents);
		const loaded = await getAllAgents();
		const persisted = JSON.parse(readFileSync(AGENTS_FILE, "utf8")) as CodingAgent[];
		const loadedAgent = loaded.find((agent) => agent.id === opencode.id)!;
		const persistedAgent = persisted.find((agent) => agent.id === opencode.id)!;

		expect(loadedAgent.opencodeProtocol).toBe("v2");
		expect(persistedAgent.opencodeProtocol).toBe("v2");
		expect(loadedAgent.configurations.every((config) => !("opencodeProtocol" in config))).toBe(true);
		expect(persistedAgent.configurations.every((config) => !("opencodeProtocol" in config))).toBe(true);
	});
});

describe("the one-time move to the Opus 5.6 default", () => {
	const claude = DEFAULT_AGENTS.find((agent) => agent.id === "builtin-claude")!;
	const OLD = "claude-auto-opus55-medium";

	/** A settings store that remembers what the resync saves, as the real file does. */
	function settingsStore(initial: Record<string, unknown>) {
		let current = { ...initial };
		vi.mocked(loadSettings).mockImplementation(async () => ({ ...current }) as never);
		vi.mocked(saveSettings).mockImplementation(async (next: unknown) => { current = { ...(next as Record<string, unknown>) }; });
		return () => current;
	}

	afterEach(() => {
		vi.mocked(loadSettings).mockReset().mockImplementation(async () => ({ agentsLayoutRevision: 10 }) as never);
		vi.mocked(saveSettings).mockReset().mockImplementation(async () => undefined);
	});

	it("moves the shipped Opus 5.5 default once, and a roll-back to it survives the next launch", async () => {
		const settings = settingsStore({ defaultAgentId: "builtin-claude", defaultConfigId: OLD, agentsLayoutRevision: AGENTS_LAYOUT_REVISION - 1 });
		writeFileSync(AGENTS_FILE, JSON.stringify([{ ...claude, defaultConfigId: OLD }]));

		const first = await getAllAgents();
		expect(first.find((a) => a.id === "builtin-claude")!.defaultConfigId).toBe("claude-auto-opus56-medium");
		expect(settings()).toMatchObject({ defaultConfigId: "claude-auto-opus56-medium", agentsLayoutRevision: AGENTS_LAYOUT_REVISION });

		// The user picks Opus 5.5 Medium again, in the agent and in Settings.
		await saveAllAgents(first.map((a) => (a.id === "builtin-claude" ? { ...a, defaultConfigId: OLD } : a)));
		await saveSettings({ ...settings(), defaultConfigId: OLD } as never);

		const second = await getAllAgents();
		expect(second.find((a) => a.id === "builtin-claude")!.defaultConfigId).toBe(OLD);
		expect(settings().defaultConfigId).toBe(OLD);
		const persisted = JSON.parse(readFileSync(AGENTS_FILE, "utf8")) as CodingAgent[];
		expect(persisted.find((a) => a.id === "builtin-claude")!.defaultConfigId).toBe(OLD);
	});
});

describe("dev3's own harness is not a stored agent", () => {
	it("never reaches agents.json, even when a caller saves it", async () => {
		const dev3 = { ...DEFAULT_AGENTS[0], id: DEV3_AGENT_ID, name: "dev3" } as CodingAgent;
		await saveAllAgents([...DEFAULT_AGENTS, dev3]);
		await getAllAgents();
		const persisted = JSON.parse(readFileSync(AGENTS_FILE, "utf8")) as CodingAgent[];
		expect(persisted.map((agent) => agent.id)).not.toContain(DEV3_AGENT_ID);
		expect(persisted.length).toBe(DEFAULT_AGENTS.length);
	});
});
