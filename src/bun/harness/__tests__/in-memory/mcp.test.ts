import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import type { HarnessContextManifest } from "../../../../shared/harness-context";
import { basename } from "node:path";

const output = scenariosInMemory(["mcp", "mcp-discovery", "tool-choices", "mcp-payload"]);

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

	it("names each broken server with an actionable, redacted reason, and the chat still settles", () => {
		const { own } = output<McpOut>("mcp");
		const byName = Object.fromEntries(own.mcp.map((problem) => [problem.name, problem]));
		expect(Object.keys(byName).sort()).toEqual(["crashy", "keyed", "locked", "missing"]);
		expect(byName.missing.error).toMatch(/^Command not found: \/nonexistent\/dev3-mcp-fixture\./);
		expect(byName.locked.error).toMatch(/HTTP 401.*token header/);
		expect(byName.crashy.error).toContain("exited before it was ready");
		expect(byName.crashy.error).toContain("fatal: bad token ••••");
		expect(byName.crashy.error).toContain("--api-key=••••");
		expect(byName.keyed.error).toMatch(/HTTP 404/);
	});

	it("shows each broken server in the turn's context list as failed, not as offering no tools (review 2844 #3)", () => {
		const { manifestJson } = output<McpOut>("mcp");
		const manifest = (JSON.parse(manifestJson) as HarnessContextManifest[]).pop() as HarnessContextManifest;
		const rows = Object.fromEntries(manifest.items.filter((item) => item.section === "mcp" && item.name === item.group).map((item) => [item.name, item]));
		expect(Object.keys(rows).sort()).toEqual(["crashy", "keyed", "locked", "missing"]);
		for (const row of Object.values(rows)) expect(row.mcpState).toBe("failed");
		expect(rows.missing.detail).toMatch(/^Command not found: \/nonexistent\/dev3-mcp-fixture\./);
		expect(rows.crashy.detail).toContain("--api-key=••••");
		for (const secret of SECRETS) expect(manifestJson).not.toContain(secret);
	});

	it("names a variable that is not set without reading anything else of the environment", () => {
		const { hostProblems } = output<McpOut>("mcp");
		expect(hostProblems.map((problem) => problem.name)).toEqual(["unset"]);
		expect(hostProblems[0].error).toContain("${SENTINEL_UNSET_VARIABLE}");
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

describe("the user's clicks on MCP tools (decisions/2026/12/22/harness-context-choices.md)", () => {
	interface ToolTurn { outcome: string; declared: string[][]; raw: string; results: string[]; reached: number; listed: string[] }
	const turnOf = (name: string) => output<Record<string, ToolTurn>>("tool-choices")[name];
	const ISSUE = "mcp__tracker__create_issue";
	const QUERY = "mcp__metrics__query_range";

	it("declares a tool the user loaded from the next message's first request, and lists it as loaded", () => {
		const loaded = turnOf("loaded");
		expect(loaded.outcome).toBe("settled");
		expect(loaded.declared[0]).toEqual([ISSUE]);
		expect(loaded.reached).toBe(2);
		expect(loaded.listed).toEqual([`${QUERY} loaded`, `${ISSUE} loaded`, "mcp__tracker__list_issues"]);
	});

	it("applies a click once: it outlives a restart, and does not undo what the agent did later", () => {
		expect(turnOf("restarted").declared[0]).toEqual([QUERY, ISSUE]);
		expect(turnOf("agentUnloaded").declared[0]).toEqual([QUERY]);
	});

	it("takes an unloaded tool out of the very next request, keeps its results and says the user did it", () => {
		const out = turnOf("userUnloaded");
		expect(out.declared[0]).toEqual([]);
		expect(out.raw).toContain(`The user unloaded these tools to save context: ${QUERY}`);
		expect(out.raw).toContain("metrics ran query_range");
		expect(out.declared[out.declared.length - 1]).toEqual([QUERY]);
		expect(out.reached).toBe(1);
		expect(turnOf("agentReloaded").declared[0]).toEqual([QUERY]);
		expect(turnOf("userReloaded").declared[0]).toEqual([QUERY, ISSUE]);
	});

	it("neither finds nor calls a tool of a server that is off here, and brings it back with the server", () => {
		const off = turnOf("serverOff");
		expect(off.declared.flat()).not.toContain(ISSUE);
		expect(off.results.join("\n")).not.toContain(`- ${ISSUE}`);
		expect(off.reached).toBe(0);
		expect(turnOf("serverBack").declared[0]).toEqual([QUERY, ISSUE]);
	});

	it("binds a click to the consent it ran under, and to its own chat", () => {
		expect(turnOf("newConsent").declared[0]).toEqual([QUERY]);
		expect(turnOf("other").declared[0]).toEqual([]);
		expect(turnOf("whileOff").declared[0]).toEqual([]);
		expect(turnOf("afterOff").declared[0]).toEqual([]);
		expect(turnOf("foreign").declared.flat()).toEqual([]);
		expect(turnOf("foreign").listed).toEqual([]);
	});
});

describe("MCP tools on demand (decisions/2026/12/22/harness-tool-discovery.md)", () => {
	interface DiscoveryTurn {
		outcome: string;
		results: string[];
		declared: string[][];
		discovery: string[][];
		schemas: string[];
		raw: string[][];
		system: string;
		firstRequestMs: number;
		mcp: { name: string; state: string }[];
		parked: string[];
		reached: string[];
	}
	const ISSUE = "mcp__tracker__create_issue";
	const LIST = "mcp__tracker__list_issues";
	const QUERY = "mcp__metrics__query_range";
	const PAGE = "mcp__team__docs__read";
	const MAIL = "mcp__mailer__send_mail";
	const turnOf = (name: string) => output<Record<string, DiscoveryTurn>>("mcp-discovery")[name];
	const notes = (turn: DiscoveryTurn) => (turn.raw[turn.raw.length - 1] ?? []).filter((message) => /eclared to you/.test(message) && message.includes("[dev3] "));

	it("declares no MCP tool before a load, and names the servers without their schemas", () => {
		const first = turnOf("first");
		expect(first.declared[0]).toEqual([]);
		expect(first.discovery[0]).toEqual(["tool_search", "tool_load", "tool_unload"]);
		expect(first.system).toContain("- tracker: Issues of every project");
		expect(first.system + first.schemas[0]).not.toContain("create_issue");
	});

	it("searches several needs across servers in one call, and names what it could not search", () => {
		const [search] = turnOf("first").results;
		expect(search).toContain(`"create an issue": 3 matches\n- ${ISSUE}: Create an issue in a project`);
		expect(search).toContain(`"query a metric": 2 matches\n- ${QUERY}:`);
		expect(search).toContain('"send an email": no match');
		expect(search).toContain("- mailer: failed. The server answered HTTP 503.");
		expect(search).not.toContain("the wrong one");
		expect(search).toContain("- team: 1 left out, named like another server's tools: docs__read");
	});

	it("loads what it can of a mixed list, with an outcome per item, callable from the next request", () => {
		const first = turnOf("first");
		const load = first.results[1];
		expect(load).toContain("Loaded 3 of 7.");
		for (const line of [`- ${ISSUE}: loaded, ~`, "- mcp__tracker__nope: not loaded. Server tracker offers no such tool", `- ${MAIL}: not loaded. Server mailer failed`, "- read: always declared", "- made_up: not loaded. No such ID"]) expect(load).toContain(line);
		expect(first.declared.slice(1, 3)).toEqual([[], [QUERY, PAGE, ISSUE]]);
		expect(first.reached.slice(0, 2).sort()).toEqual(['metrics/query_range {"expr":"up"}', 'tracker/create_issue {"title":"one"}']);
	});

	it("takes an unload and two loads in one message, and keeps the history and the prompt's prefix", () => {
		const first = turnOf("first");
		expect(first.results[4]).toContain(`Unloaded 1 of 3.\n- ${ISSUE}: unloaded\n- mcp__tracker__close_issue: was not loaded\n- bash: always declared, it cannot be unloaded`);
		expect(first.results[5]).toContain(`- ${LIST}: loaded`);
		expect(first.results[6]).toContain(`- ${LIST}: already loaded`);
		expect(first.declared[4]).toEqual([QUERY, PAGE, LIST]);
		// The unloaded tool's call never reaches its server; its earlier call and result stay.
		expect(first.reached.slice(2)).toEqual(['tracker/list_issues {"project":"p"}', 'team__docs/read {"page":"home"}']);
		expect(first.raw[5].join("\n")).toContain("tracker ran create_issue");
		for (const [index, raw] of first.raw.slice(1).entries()) expect(raw.slice(0, first.raw[index].length)).toEqual(first.raw[index]);
	});

	it("keeps loaded tools over a restart with the server's new definition, and finds a server that came up", () => {
		const second = turnOf("second");
		expect(second.declared[0]).toEqual([QUERY, PAGE, LIST]);
		expect(second.schemas[0]).toContain("over a time range, by step");
		expect(second.reached).toEqual(['metrics/query_range {"expr":"up","step":"1m"}', 'mailer/send_mail {"to":"a"}']);
		expect(notes(second)).toEqual([]);
	});

	it("keeps them for another model, through a provider's retry and through a compaction", () => {
		const { declared, reached } = turnOf("switched");
		expect(declared[0]).toEqual([MAIL, QUERY, PAGE, LIST]);
		// The failed request and its retry declare the same tools, and the load ran once.
		expect(declared[1]).toContain("mcp__team__roster");
		expect(declared[2]).toEqual(declared[1]);
		expect(reached).toEqual(["team/roster {}"]);
		expect(turnOf("compacted").outcome).toBe("settled");
		expect(turnOf("afterCompact").declared).toEqual([declared[2]]);
	});

	it("restores nothing loaded under an older consent, says so, and loads it again on request", () => {
		const turn = turnOf("reconsented");
		expect(turn.declared[0]).not.toContain(LIST);
		expect(turn.results[0]).toMatch(/\(error\)/);
		expect(turn.reached).toEqual(['tracker/list_issues {"project":"q"}']);
		expect(notes(turn)).toHaveLength(1);
		expect(notes(turn)[0]).toContain(`No longer declared to you: ${LIST}.`);
	});

	it("withdraws a down server's tools for as long as it is down, and drops all when every server is off", () => {
		const down = turnOf("wentDown");
		expect(down.declared[0]).not.toContain(MAIL);
		expect(down.reached).toEqual([]);
		expect(down.mcp).toEqual([expect.objectContaining({ name: "mailer", state: "failed" })]);
		const back = turnOf("cameBack");
		expect(back.reached).toEqual(['mailer/send_mail {"to":"c"}']);
		expect(notes(back).pop()).toContain(`Declared to you again: ${MAIL}.`);
		const off = turnOf("allOff");
		expect([off.declared[0], off.discovery[0]]).toEqual([[], []]);
		expect(notes(off).pop()).toContain("No MCP server is on for this chat now.");
	});

	it("keeps each chat, and each branch of an edited one, to its own loads", () => {
		expect(turnOf("other").declared).toEqual([[], []]);
		expect(turnOf("other").reached).toEqual([]);
		expect(turnOf("beforeEdit").declared.pop()).toEqual([ISSUE]);
		expect(turnOf("edited").declared).toEqual([[]]);
	});

	it("lets a script call only a loaded MCP tool, and none while the user approves calls", () => {
		const scripts = turnOf("scripts");
		expect(scripts.results.find((result) => result.startsWith("codemode"))).toContain("this tool is not loaded");
		expect(scripts.reached).toEqual(['tracker/create_issue {"title":"nested"}']);
		// Search and load never ask; the script does, and approving it approves no MCP call inside it.
		expect(turnOf("gated").parked).toEqual(["codemode"]);
		const run = turnOf("gatedRun");
		expect(run.results.join("\n")).toContain("a script cannot call an MCP tool while the user approves calls");
		expect(run.reached).toEqual([]);
	});

	it("waits for a slow server in the search, not before the first request", () => {
		const slow = turnOf("slow");
		expect(slow.results[0]).toContain("- mcp__slow__translate:");
		expect(slow.firstRequestMs).toBeLessThan(1_500);
	});

	it("offers none of it for someone else's code", () => {
		const foreign = turnOf("foreign");
		expect([foreign.declared[0], foreign.discovery[0]]).toEqual([[], []]);
		expect(foreign.system).not.toContain("mcp_servers");
	});

	it("declares a definition that changed since the search as it is now, and says so", () => {
		const evolved = turnOf("evolved");
		expect(evolved.results[4]).toContain("Its definition changed since you searched");
		expect(evolved.schemas[evolved.schemas.length - 1]).toContain('"loud"');
		expect(evolved.results[5]).toBe("mcp__evolving__echo: stdio-echo:a");
	});

	it("adds under 5 KB for 10 servers with 200 tools until something is loaded", () => {
		interface Request { mcpTools: number; bytes: number }
		const { withoutServers, withServers } = output<{ withoutServers: Request[]; withServers: Request[] }>("mcp-payload");
		expect(withServers.map((request) => request.mcpTools)).toEqual([0, 0, 3, 3]);
		expect(withServers[0].bytes - withoutServers[0].bytes).toBeLessThan(5_000);
	});
});
