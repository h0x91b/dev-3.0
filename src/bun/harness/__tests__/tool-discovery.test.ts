import { describe, expect, it, vi } from "vitest";
import { Bm25Ranker, createToolSearchDocument } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/tool-search/tool.js";
import type { HarnessMcpLaunch } from "../mcp-servers";
import { McpStatusRecorder } from "../mcp-turn";
import { ToolSwitches } from "../tool-switches";
import { MAX_SEARCH_CHARS, ToolDiscovery, type ToolDiscoveryOptions } from "../tool-discovery";

const launch = (name: string, over: Partial<HarnessMcpLaunch> = {}): HarnessMcpLaunch => ({ name, transport: "http", url: "https://mcp.example.com/mcp", headers: {}, approval: `${name}-1`, ...over }) as HarnessMcpLaunch;

interface Tool {
	name: string;
	description: string;
	parameters: unknown;
	exposure?: string;
	namespace?: { name: string };
	execute?: (id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: { text: string }[]; details: unknown; isError?: boolean }>;
}

/** The parts of pi's extension API the tools use, with a stand-in for pi's MCP extension behind `watchMcp`. */
function setup(launches: HarnessMcpLaunch[], options: Partial<ToolDiscoveryOptions> = {}) {
	const tools = new Map<string, Tool>([["bash", { name: "bash", description: "Run", parameters: {}, exposure: "direct" }]]);
	let active = ["bash"];
	let ready: Promise<void> = Promise.resolve();
	const reconnect = vi.fn(async (_args: string) => {});
	const recorder = new McpStatusRecorder([]);
	const api = {
		registerTool: (tool: Tool) => tools.set(tool.name, tool),
		getAllTools: () => [...tools.values()],
		getActiveTools: () => [...active],
		setActiveTools: (names: string[]) => {
			active = names;
		},
		on: () => {},
		registerCommand: () => {},
	};
	let mcp!: typeof api & { on: (event: string, handler: unknown) => void; registerCommand: (name: string, command: unknown) => void };
	const discovery = new ToolDiscovery({ ranker: { Bm25Ranker, createToolSearchDocument } as never, launches, recorder, asks: () => false, waitMs: 40, reconnectAfterMs: 0, ...options });
	void discovery.watchMcp(((pi: typeof mcp) => {
		mcp = pi;
		pi.on("tool_call", () => ready);
		pi.registerCommand("mcp", { handler: reconnect });
	}) as never)(api as never);
	void discovery.factory(api as never);
	const run = (name: string, params: Record<string, unknown>, signal?: AbortSignal) => (tools.get(name)?.execute as NonNullable<Tool["execute"]>)("id", params, signal);
	return {
		discovery,
		recorder,
		reconnect,
		active: () => active.filter((name) => name.startsWith("mcp__")),
		offer: (server: string, name: string, description = name, parameters: unknown = {}) => mcp.registerTool({ name: `mcp__${server}__${name}`, description, parameters, exposure: "deferred", namespace: { name: `mcp__${server}` } }),
		holdServers: (until: Promise<void>) => {
			ready = until;
		},
		start: (branch: unknown[] = []) => discovery.start(branch as never, new AbortController().signal),
		run,
		text: async (name: string, params: Record<string, unknown>) => (await run(name, params)).content[0].text,
	};
}

const loadedEntry = (id: string, server: string, approval: string) => ({ type: "message", message: { role: "toolResult", toolName: "tool_load", details: { tools: { loaded: [{ id, server, approval }] } } } });

describe("the tools' own limits", () => {
	it("keeps a whole result within its size, says how much it left out, and redacts secrets", async () => {
		const at = setup([launch("docs")], { secrets: ["sentinel-secret-1"] });
		for (let i = 0; i < 200; i++) at.offer("docs", `report_${i}`, `report sentinel-secret-1 ${"long words ".repeat(60)}`);
		await at.start();
		const text = await at.text("tool_search", { queries: Array.from({ length: 8 }, (_, i) => `report ${i}`), limit: 20 });
		expect(text.length).toBeLessThanOrEqual(MAX_SEARCH_CHARS + 100);
		expect(text).toMatch(/"report 0": 20 of 200 matches/);
		expect(text).not.toContain("sentinel-secret-1");
	});
});

describe("what stays loaded", () => {
	it("restores a load only under the consent it ran under, even if the server connects later", async () => {
		const at = setup([launch("docs"), launch("old", { approval: "old-2" })], { waitMs: 1_000 });
		at.offer("old", "read");
		at.holdServers(new Promise(() => {}));
		const started = at.start([loadedEntry("mcp__docs__read", "docs", "docs-1"), loadedEntry("mcp__old__read", "old", "old-1"), loadedEntry("mcp__gone__read", "gone", "gone-1")]);
		at.offer("docs", "read");
		at.offer("docs", "write");
		await started;
		expect(at.active()).toEqual(["mcp__docs__read"]);
	});
});

describe("a tool the user switched off", () => {
	it("is neither found, loaded nor restored, and does not make its server look broken", async () => {
		const at = setup([launch("docs")], { switches: new ToolSwitches({ toolsOff: ["mcp__docs__drop"], extensionsOff: [] }) });
		at.offer("docs", "drop");
		await at.start([loadedEntry("mcp__docs__drop", "docs", "docs-1")]);
		expect(at.active()).toEqual([]);
		expect(await at.text("tool_search", { queries: ["drop"] })).toMatch(/no match\n\n0 on-demand/);
		expect(await at.text("tool_load", { ids: ["mcp__docs__drop"] })).toContain("The user switched it off in this chat");
		expect(at.active()).toEqual([]);
	});
});
