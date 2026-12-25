import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import { basename } from "node:path";

const output = scenariosInMemory(["mcp"]);

describe("MCP servers the user approved (decisions/2026/12/21/harness-mcp-servers.md)", () => {
	interface McpOut {
		own: { outcome: string; toolResults: string[]; mcp: { name: string; state: string; error?: string }[]; activeTools: string[]; resultJson: string };
		manifestJson: string;
		startsAfterOwn: number;
		probes: Record<string, { ok: boolean; tools?: { name: string }[]; error?: string }>;
		unapprovedProbe: string;
		guards: {
			foreignOffered: string[];
			foreignMcp: unknown[];
			subagent: string;
			subagentTools: string[];
			startsBeforeGuards: number;
			startsAfterGuards: number;
			hostGuards: Record<string, number>;
		};
		hostProblems: { name: string; state: string; error?: string }[];
		stale: Record<"off" | "backOn" | "replaced", { bound: string | null; loaded: number; approval: string; newCalls: { call: string; argv: string[] }[] }>;
		changedProbe: string;
		calls: { call: string; argv: string[] }[];
		written: { file: string; text: string }[];
		afterDisable: { names: string[]; toolResults: string[] };
		afterEdit: string[];
		states: Record<string, string>;
		overviewJson: string;
		park: { parked: string[]; ranTools: string[]; ranOutcome: string };
		reports: { env: string[]; cwd: string; sentinels: string[]; argv: string[] }[];
		httpRequests: { method: string; authorized: boolean }[];
		fileMode: number;
	}
	const SECRETS = [
		"sentinel-http-token-1234",
		"sentinel-approved-9012",
		"sentinel-shell-token-5678",
		"sentinel-account-key-3456",
		"sentinel-wrong-token-0000",
		"sentinel-dev3-identity",
		"sentinel-arg-token-8888",
		"sentinel-url-key-7777",
	];

	it("calls a stdio and a streamable-HTTP server's tools in a chat turn, once it found and loaded them", () => {
		const out = output<McpOut>("mcp");
		expect(out.own.outcome).toBe("settled");
		const [search, load, ...calls] = out.own.toolResults;
		expect(search).toContain("- mcp__local__echo: Echoes its text back.");
		// The four broken servers are named, so a partial answer never reads as a complete one.
		expect(search.split("Not searched:")[1].match(/^- \w+: failed\./gm)).toHaveLength(4);
		expect(load).toContain("Loaded 2 of 2.");
		expect(calls.sort()).toEqual(["mcp__local__echo: stdio-echo:ping", "mcp__remote__echo: http-echo:ping"]);
		expect(out.own.activeTools.sort()).toEqual(["mcp__local__echo", "mcp__remote__echo"]);
	});

	it("starts a stdio server in home with the OS basics and its own approved variables only", () => {
		const out = output<McpOut>("mcp");
		for (const start of out.reports) {
			expect(start.env).toEqual(["HOME", "MCP_FIXTURE_REPORT", "MCP_FIXTURE_TOKEN", "PATH"]);
			expect(start.sentinels).toEqual(["MCP_FIXTURE_TOKEN=sentinel-approved-9012"]);
			expect(start.cwd.endsWith("/home")).toBe(true);
		}
	});

	it("leaks no secret into the turn result, the test results or the renderer's overview", () => {
		const out = output<McpOut>("mcp");
		const shown = [out.own.resultJson, JSON.stringify(out.probes), out.overviewJson, JSON.stringify(out.own.mcp), JSON.stringify(out.hostProblems)].join("\n");
		for (const secret of SECRETS) expect(shown).not.toContain(secret);
		expect(out.fileMode).toBe(0o600);
	});

	it("tests only an approved server, and reports what it offers or why it failed", () => {
		const out = output<McpOut>("mcp");
		expect(out.probes.local.tools?.map((tool) => tool.name)).toEqual(["echo", "whoami"]);
		expect(out.probes.remote.tools?.map((tool) => tool.name)).toEqual(["echo"]);
		expect(out.probes.missing.ok).toBe(false);
		expect(out.probes.locked.error).toMatch(/HTTP 401/);
		expect(out.unapprovedProbe).toMatch(/only after you approve it/);
		expect(out.changedProbe).toMatch(/only after you approve it/);
	});

	it("writes no secret into the session, the agent dir or dev3's logs", () => {
		const { written } = output<McpOut>("mcp");
		expect(written.length).toBeGreaterThan(0);
		expect(written.map((entry) => basename(entry.file))).not.toEqual(expect.arrayContaining(["mcp.json"]));
		for (const { file, text } of written) for (const secret of SECRETS) expect(text.includes(secret), `${secret} in ${file}`).toBe(false);
	});

	it("connects nothing for someone else's code, a /compact or a subagent", () => {
		const { guards } = output<McpOut>("mcp");
		expect(guards.foreignOffered).toEqual([]);
		expect(guards.foreignMcp).toEqual([]);
		expect(guards.subagent).toBe("settled");
		expect(guards.subagentTools).toEqual([]);
		expect(guards.startsAfterGuards).toBe(guards.startsBeforeGuards);
		expect(guards.hostGuards).toEqual({ foreign: 0, compact: 0, subagent: 0 });
	});

	it("keeps a disabled server off across a reload, and an edited one off until it is approved again", () => {
		const out = output<McpOut>("mcp");
		expect(out.afterDisable.names).not.toContain("local");
		expect(out.afterDisable.toolResults.filter((result) => result.startsWith("mcp__"))).toEqual(["mcp__remote__echo: http-echo:ping"]);
		expect(out.afterEdit).not.toContain("remote");
		expect(out.states).toMatchObject({ local: "off", remote: "changed", unapproved: "off" });
	});

	it("parks an MCP call for approval and runs it once approved, even before the server reconnects", () => {
		const { park } = output<McpOut>("mcp");
		expect(park.parked).toEqual(["mcp__local__echo"]);
		expect(park.ranTools[0]).toBe("mcp__local__echo: stdio-echo:ping");
		expect(park.ranOutcome).toBe("settled");
	});

	it("never runs an approved parked call on a server turned off, back on, or replaced under the same name", () => {
		const out = output<McpOut>("mcp");
		for (const replay of Object.values(out.stale)) {
			expect(replay.bound).toMatch(/^[0-9a-f-]{36}$/);
			expect(replay.approval).toContain("Not run: the MCP server behind this call");
			expect(replay.newCalls).toEqual([]);
		}
		expect([out.stale.off.loaded, out.stale.backOn.loaded, out.stale.replaced.loaded]).toEqual([0, 1, 1]);
		expect(out.calls.flatMap((call) => call.argv)).not.toContain("--variant=replacement");
	});
});

