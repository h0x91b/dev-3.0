import { describe, expect, it, vi } from "vitest";
import { Bm25Ranker, createToolSearchDocument } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/extensions/tool-search/tool.js";
import { isGatedTool, runsOnlyInItsTurn } from "../approvals";
import type { HarnessMcpLaunch } from "../mcp-servers";
import { McpStatusRecorder } from "../mcp-turn";
import { MAX_IDS, MAX_QUERIES, MAX_SEARCH_CHARS, replayLoads, serversSection, ToolDiscovery, type ToolDiscoveryOptions } from "../tool-discovery";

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
	it("takes arrays with stated limits, and none of the three waits for an approval", () => {
		const { discovery } = setup([launch("docs")]);
		expect(discovery).toBeDefined();
		expect([MAX_QUERIES, MAX_IDS]).toEqual([8, 20]);
		for (const name of ["tool_search", "tool_load", "tool_unload"]) {
			expect(isGatedTool(name, "<inline:tool-search>")).toBe(false);
			// Another extension's tool under the same name is not dev3's.
			expect(isGatedTool(name, "/somewhere/else.ts")).toBe(true);
		}
		expect(runsOnlyInItsTurn("tool_load", "<inline:tool-search>")).toBe(true);
	});

	it("keeps a whole result within its size, says how much it left out, and redacts secrets", async () => {
		const at = setup([launch("docs")], { secrets: ["sentinel-secret-1"] });
		for (let i = 0; i < 200; i++) at.offer("docs", `report_${i}`, `report sentinel-secret-1 ${"long words ".repeat(60)}`);
		await at.start();
		const text = await at.text("tool_search", { queries: Array.from({ length: 8 }, (_, i) => `report ${i}`), limit: 20 });
		expect(text.length).toBeLessThanOrEqual(MAX_SEARCH_CHARS + 100);
		expect(text).toMatch(/"report 0": 20 of 200 matches/);
		expect(text).not.toContain("sentinel-secret-1");
	});

	it("keeps the server list bounded and the same whatever has connected", () => {
		const many = Array.from({ length: 200 }, (_, i) => launch(`server-${i}`, { description: "d".repeat(300) }));
		const text = serversSection(many);
		expect(text.length).toBeLessThanOrEqual(4_096);
		expect(text).toMatch(/- … \d+ more; tool_search covers them too$/);
		expect(serversSection([launch("b"), launch("a")])).toBe(serversSection([launch("a"), launch("b")]));
	});
});

describe("servers that do not answer", () => {
	it("bounds the wait, names the silent server, and still finds the others' tools", async () => {
		const at = setup([launch("docs"), launch("hung")]);
		at.offer("docs", "read", "Read a page");
		at.holdServers(new Promise(() => {}));
		await at.start();
		const text = await at.text("tool_search", { queries: ["read a page"] });
		expect(text).toContain("- mcp__docs__read: Read a page");
		expect(text).toContain("- hung: still connecting, search again later");
		expect(await at.text("tool_load", { ids: ["mcp__hung__x"] })).toContain("Server hung is still connecting");
	});

	it("stops waiting when the turn is stopped", async () => {
		const at = setup([launch("hung")], { waitMs: 60_000 });
		at.holdServers(new Promise(() => {}));
		await at.start();
		const stop = new AbortController();
		const search = at.run("tool_search", { queries: ["x"] }, stop.signal);
		stop.abort();
		await expect(search).rejects.toThrow();
	});

	it("tries a failed server again on a later search", async () => {
		const at = setup([launch("docs")], { reconnectAfterMs: -1 });
		at.recorder.fail(launch("docs"), new Error("boom"));
		at.reconnect.mockImplementation(async () => {
			at.offer("docs", "read", "Read a page");
		});
		await at.start();
		expect(await at.text("tool_search", { queries: ["read"] })).toContain("mcp__docs__read");
		expect(at.reconnect.mock.calls[0][0]).toBe("reconnect docs");
	});
});

describe("what stays loaded", () => {
	it("replays loads and unloads in order", () => {
		const branch = [loadedEntry("a", "s", "1"), loadedEntry("b", "s", "1"), { type: "message", message: { role: "toolResult", toolName: "tool_unload", details: { tools: { unloaded: ["a"] } } } }, { type: "message", message: { role: "toolResult", toolName: "bash", details: { tools: { loaded: [{ id: "c" }] } } } }];
		expect([...replayLoads(branch)]).toEqual([["b", { server: "s", approval: "1" }]]);
	});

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

	it("declares the tool of an approved parked call that no load recorded, as one from before tools loaded on demand", async () => {
		const at = setup([launch("docs")]);
		at.offer("docs", "read");
		await at.discovery.start([], new AbortController().signal, [{ name: "mcp__docs__read", approval: "docs-1" }]);
		expect(at.active()).toEqual(["mcp__docs__read"]);
	});

	it("applies parallel loads and unloads in the order they were written", async () => {
		const at = setup([launch("docs")]);
		at.offer("docs", "read");
		at.offer("docs", "write");
		await at.start();
		const [load, unload, again] = await Promise.all([
			at.text("tool_load", { ids: ["mcp__docs__read", "mcp__docs__read", "mcp__docs__write"] }),
			at.text("tool_unload", { ids: ["mcp__docs__read"] }),
			at.text("tool_load", { ids: ["mcp__docs__write"] }),
		]);
		expect(load).toContain("Loaded 2 of 2.");
		expect(unload).toContain("Unloaded 1 of 1.");
		expect(again).toContain("already loaded");
		expect(at.active()).toEqual(["mcp__docs__write"]);
	});

	it("reports a load that got nothing as an error", async () => {
		const at = setup([launch("docs")]);
		at.offer("docs", "read");
		await at.start();
		expect((await at.run("tool_load", { ids: ["mcp__docs__nope", "bogus"] })).isError).toBe(true);
		expect((await at.run("tool_load", { ids: ["mcp__docs__nope", "mcp__docs__read"] })).isError).toBeUndefined();
	});
});
