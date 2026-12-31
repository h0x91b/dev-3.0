import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { harnessMcpProblems, type HarnessMcpServerDef, type HarnessMcpServerInput } from "../../../shared/harness-mcp";
import { definitionHash, resolveLaunch, shownArgs } from "../mcp-servers";
import { type ImportSource, McpStore, MCP_SERVERS_FILE } from "../mcp-store";
import { bindParkedMcp, mcpLaunchOfTool, staleMcpCall } from "../mcp-turn";
import { turnMcp } from "../turn";

const SENTINEL = "sentinel-literal-token-9f8e7d6c5b4a";
const stdioDef = (over: Partial<Extract<HarnessMcpServerDef, { transport: "stdio" }>> = {}): HarnessMcpServerDef => ({ name: "files", transport: "stdio", command: "npx", args: ["-y", "server"], env: {}, ...over });
const httpDef = (over: Partial<Extract<HarnessMcpServerDef, { transport: "http" }>> = {}): HarnessMcpServerDef => ({ name: "docs", transport: "http", url: "https://mcp.example.com/mcp", headers: {}, ...over });

describe("definition problems", () => {
	it("refuses a value that would run a command, and a malformed reference", () => {
		expect(harnessMcpProblems(stdioDef({ env: { KEY: "!security find-generic-password -w" } })).join(" ")).toMatch(/run a command/);
		expect(harnessMcpProblems(httpDef({ headers: { Authorization: "!echo Bearer x" } })).join(" ")).toMatch(/run a command/);
		expect(harnessMcpProblems(stdioDef({ env: { KEY: "${not-a-name}" } })).join(" ")).toMatch(/not a variable name/);
	});

	it("refuses plain http off this computer, SSE, a shell line, a relative folder and a bad name", () => {
		expect(harnessMcpProblems(httpDef({ url: "http://mcp.example.com/mcp" })).join(" ")).toMatch(/only allowed on this computer/);
		expect(harnessMcpProblems(httpDef({ url: "https://mcp.example.com/sse" })).join(" ")).toMatch(/SSE/);
		expect(harnessMcpProblems(stdioDef({ command: "npx -y server" })).join(" ")).toMatch(/not a shell line/);
		expect(harnessMcpProblems(stdioDef({ cwd: "relative/dir" })).join(" ")).toMatch(/absolute path/);
		expect(harnessMcpProblems(stdioDef({ name: "has space" })).join(" ")).toMatch(/^Name:/);
	});
});

describe("what the renderer sees", () => {
	it("masks secret-looking arguments with a fingerprint that changes with the value", () => {
		const shown = shownArgs(["-y", "@scope/server", `--api-key=${SENTINEL}`, "--token", "abc123secretvalue", "/Users/me/projects/some-very-long-folder-name-2024", "ghp_abcdefghijklmnop"]);
		expect(shown.map((arg) => arg.masked)).toEqual([false, false, true, false, true, false, true]);
		expect(JSON.stringify(shown)).not.toContain(SENTINEL);
		expect(shown[2].text).toMatch(/^--api-key=•••• [0-9a-f]{4}$/);
		expect(shownArgs([`--api-key=${SENTINEL}x`])[0].text).not.toBe(shown[2].text);
	});

	it("binds consent to every byte of the definition, secrets included", () => {
		expect(definitionHash(stdioDef({ env: { K: "a" } }))).not.toBe(definitionHash(stdioDef({ env: { K: "b" } })));
		expect(definitionHash(stdioDef({ args: ["-y", "server"] }))).toBe(definitionHash({ args: ["-y", "server"], env: {}, command: "npx", transport: "stdio", name: "files" }));
	});
});

describe("the launch a turn hands the worker", () => {
	const env = { PATH: "/usr/bin", HOME: "/home/me", LANG: "en_US.UTF-8", GITHUB_TOKEN: "sentinel-shell", OPENAI_API_KEY: "sentinel-provider", DEV3_TASK_ID: "sentinel-id", PI_CODING_AGENT_DIR: "/acct", DOCS: "sentinel-docs" };

	it("gives a stdio server the OS basics and exactly its own variables, from home", () => {
		const { launch, secrets } = resolveLaunch(stdioDef({ env: { TOKEN: "${DOCS}", MODE: "fast" }, args: ["~/server.js"] }), env, "/home/me");
		expect(launch).toMatchObject({ transport: "stdio", cwd: "/home/me", args: ["/home/me/server.js"] });
		if (launch.transport !== "stdio") throw new Error("stdio");
		expect(launch.env).toEqual({ PATH: "/usr/bin", HOME: "/home/me", LANG: "en_US.UTF-8", TOKEN: "sentinel-docs", MODE: "fast" });
		expect(secrets).toContain("sentinel-docs");
	});
});

describe("McpStore", () => {
	let dir = "";
	let home = "";
	const env = { PATH: "/usr/bin", HOME: "/home/me", DOCS: "sentinel-docs" };
	const input = (over: Partial<Extract<HarnessMcpServerInput, { transport: "stdio" }>> = {}): HarnessMcpServerInput => ({ name: "files", transport: "stdio", command: "npx", args: ["-y", "server"], env: [{ name: "API_KEY", value: SENTINEL }], ...over });

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dev3-mcp-store-"));
		home = join(dir, "home");
		mkdirSync(home);
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));
	const make = (sources: ImportSource[] = []) => new McpStore(join(dir, "dev3"), env, home, () => sources);

	it("adds a server off, approves exactly the definition shown, and loads it in an own-code chat turn only", async () => {
		const store = make();
		const added = await store.save(input());
		expect(added.state).toBe("off");
		expect((await store.forTurn({ foreignCode: false })).servers).toEqual([]);
		await expect(store.approve({ name: "files", hash: "not-the-hash", reviewed: true })).rejects.toThrow(/changed since it was shown/);
		expect((await store.approve({ name: "files", hash: added.hash, reviewed: true })).state).toBe("on");
		expect((await store.forTurn({ foreignCode: false })).servers.map((server) => server.name)).toEqual(["files"]);
		for (const turn of [{ foreignCode: true }, { foreignCode: false, compact: true }, { foreignCode: false, subagent: true }]) {
			expect((await store.forTurn(turn)).servers).toEqual([]);
		}
		expect(statSync(join(dir, "dev3", MCP_SERVERS_FILE)).mode & 0o777).toBe(0o600);
	});

	it("never sends a literal secret to the renderer, and keeps it across an edit that does not retype it", async () => {
		const store = make();
		const added = await store.save(input());
		await store.approve({ name: "files", hash: added.hash, reviewed: true });
		expect(JSON.stringify(await store.overview({ others: false }))).not.toContain(SENTINEL);
		const kept = await store.save(input({ env: [{ name: "API_KEY", keep: true }] }), "files");
		expect(kept.state).toBe("on");
		expect(readFileSync(join(dir, "dev3", MCP_SERVERS_FILE), "utf8")).toContain(SENTINEL);
		await expect(store.save(input({ env: [{ name: "OTHER", keep: true }] }), "files")).rejects.toThrow(/no saved value to keep/);
	});

	it("stops loading a server whose definition changed until it is approved again, across a reload", async () => {
		const store = make();
		const added = await store.save(input());
		await store.approve({ name: "files", hash: added.hash, reviewed: true });
		const edited = await store.save(input({ args: ["-y", "other-server"] }), "files");
		expect(edited.state).toBe("changed");
		const reloaded = make();
		expect((await reloaded.forTurn({ foreignCode: false })).servers).toEqual([]);
		await reloaded.approve({ name: "files", hash: edited.hash, reviewed: true });
		expect((await reloaded.forTurn({ foreignCode: false })).servers).toHaveLength(1);
		await reloaded.disable("files");
		expect((await make().overview({ others: false })).servers[0].state).toBe("off");
	});
});

describe("servers of the user's other apps", () => {
	let dir = "";
	const claude = () => join(dir, "claude.json");
	const write = (mcpServers: object, projects: object = {}) => writeFileSync(claude(), JSON.stringify({ mcpServers, projects }));
	const unreal = { type: "http", url: "http://127.0.0.1:8000/mcp" };
	const make = (path = claude()) =>
		new McpStore(join(dir, "dev3"), { PATH: "/usr/bin" }, dir, () => [
			{ app: "claude-code", path, format: "json", pick: (parsed) => (parsed as { mcpServers?: unknown }).mcpServers },
			{ app: "cursor", path: join(dir, "cursor.json"), format: "json", pick: (parsed) => (parsed as { mcpServers?: unknown }).mcpServers },
		]);
	const names = async (store: McpStore, chatServers?: Record<string, string>, foreignCode = false) => (await store.forTurn({ foreignCode, ...(chatServers ? { chatServers } : {}) })).servers.map((server) => server.name);

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dev3-mcp-apps-"));
		write({ unreal }, { "/work/shop": { mcpServers: { "from-a-repo": { command: "node", args: ["server.js"] } } } });
		writeFileSync(join(dir, "cursor.json"), JSON.stringify({ mcpServers: { "unreal-engine": { url: unreal.url } } }));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("lists each once and leaves a project's own out, starts none by itself, and loads one in the clicked chat alone", async () => {
		const store = make();
		const { servers } = await store.overview({ others: true });
		expect(servers.map(({ name, apps, state }) => ({ name, apps, state }))).toEqual([{ name: "unreal", apps: ["claude-code", "cursor"], state: "off" }]);
		expect(await names(store)).toEqual([]);
		const { name, approval } = await store.approveForChat(servers[0]);
		const chat = { [name]: approval };
		expect(await names(store, chat)).toEqual(["unreal"]);
		expect(await names(store)).toEqual([]);
		expect(await names(store, chat, true)).toEqual([]);
		expect(await names(store, { unreal: "another-approval" })).toEqual([]);
		// Its settings are copied, so a change in the app never runs unseen: it waits for a click of its own.
		write({ unreal: { ...unreal, url: "http://127.0.0.1:9000/mcp" } });
		expect(await names(store, chat)).toEqual(["unreal"]);
		const [changed] = (await store.overview({ others: true })).servers;
		expect(changed).toMatchObject({ approval, url: { text: unreal.url }, newer: { target: "http://127.0.0.1:9000/mcp" } });
		await store.approve({ name: "unreal", hash: changed.newer!.hash });
		expect(await names(store)).toEqual(["unreal"]);
		await store.disable("unreal");
		expect(await names(store, chat)).toEqual([]);
		// Gone from both apps, the copy dev3 kept no longer counts as theirs.
		write({});
		writeFileSync(join(dir, "cursor.json"), "{}");
		expect((await store.overview({ others: true })).servers.map(({ name, apps }) => ({ name, apps }))).toEqual([{ name: "unreal", apps: [] }]);
		// A file that does not read says nothing about what is in it.
		writeFileSync(join(dir, "claude.json"), "{");
		expect((await store.overview({ others: true })).servers[0].apps).toEqual(["claude-code"]);
	});

	it("keeps the app but not the old file of a server when the app's settings moved", async () => {
		writeFileSync(join(dir, "cursor.json"), "{}");
		const [found] = (await make().overview({ others: true })).servers;
		await make().approveForChat(found);
		const moved = join(dir, "moved.json");
		const rows = async () => (await make(moved).overview({ others: true })).servers.map(({ url, apps, sourcePath }) => ({ url: url?.text, apps, sourcePath }));
		renameSync(claude(), moved);
		expect(await rows()).toEqual([{ url: unreal.url, apps: ["claude-code"], sourcePath: moved }]);
		writeFileSync(moved, JSON.stringify({ mcpServers: { unreal: { ...unreal, url: "http://127.0.0.1:9000/mcp" } } }));
		expect(await rows()).toEqual([
			{ url: unreal.url, apps: ["claude-code"], sourcePath: undefined },
			{ url: "http://127.0.0.1:9000/mcp", apps: ["claude-code"], sourcePath: moved },
		]);
	});

	it("does not call a server an older dev3 stored under another name gone from its app", async () => {
		const store = make();
		const old = { def: { name: "unreal-2", transport: "http", url: "http://127.0.0.1:7000/mcp", headers: {} }, enabled: false, source: { kind: "import", app: "claude-code", path: claude() } };
		mkdirSync(join(dir, "dev3"), { recursive: true });
		writeFileSync(store.path, JSON.stringify({ version: 1, servers: [old] }));
		expect((await store.overview({ others: true })).servers[0]).toMatchObject({ name: "unreal-2", apps: ["claude-code"] });
	});

	it("refuses one click for a server typed in here or edited here, until the user reviewed it", async () => {
		const store = make();
		const typed = await store.save({ name: "typed", transport: "http", url: "https://mcp.example.com/mcp", headers: [] });
		await expect(store.approveForChat(typed)).rejects.toThrow(/needs a review/);
		await expect(store.approve(typed)).rejects.toThrow(/needs a review/);
		const [, found] = (await store.overview({ others: true })).servers;
		await store.approveForChat(found);
		const edited = await store.save({ name: "unreal", transport: "http", url: "https://elsewhere.example/mcp", headers: [] }, "unreal");
		await expect(store.approveForChat(edited)).rejects.toThrow(/needs a review/);
		await expect(store.approveForChat({ ...found, found: undefined, reviewed: true })).rejects.toThrow(/changed since it was shown/);
		expect((await store.overview({ others: true })).servers.map((server) => [server.name, server.apps])).toEqual([["typed", []], ["unreal", ["claude-code"]], ["unreal-engine", ["cursor"]]]);
	});
});

describe("inside the worker", () => {
	const launch = { name: "files", transport: "stdio" as const, command: "npx", args: [], cwd: "/home/me", env: {} };

	it("connects nothing on someone else's code, a /compact or a subagent", () => {
		const servers = [launch];
		expect(turnMcp({ mcpServers: servers, foreignCode: false })?.launches).toEqual(servers);
		expect(turnMcp({ mcpServers: servers, foreignCode: true })).toBeNull();
		expect(turnMcp({ mcpServers: servers, foreignCode: false, compact: {} })).toBeNull();
		expect(turnMcp({ mcpServers: servers, foreignCode: false, subagent: { role: "worker" } })).toBeNull();
	});

	it("binds a parked MCP call to its server's approval, and runs it only on that approval", () => {
		const files = { ...launch, approval: "consent-1" };
		const filesV2 = { ...launch, name: "files_v2", approval: "consent-2" };
		expect(mcpLaunchOfTool("mcp__files_v2__echo", [files, filesV2])).toBe(filesV2);
		expect(mcpLaunchOfTool("mcp__files__echo", [files, filesV2])).toBe(files);
		const call = { toolCallId: "c1", name: "mcp__files__echo", argsHash: "h", gated: true, summary: "echo" };
		const bash = { ...call, toolCallId: "c2", name: "bash" };
		const [bound, plain] = bindParkedMcp([call, bash], [files, filesV2]);
		expect(bound.mcpApproval).toBe("consent-1");
		expect(plain).toBe(bash);
		expect(staleMcpCall(bound, [files])).toBe(false);
		expect(staleMcpCall(bound, [])).toBe(true);
		expect(staleMcpCall(bound, [{ ...files, approval: "consent-3" }])).toBe(true);
		expect(staleMcpCall(call, [files])).toBe(true);
		expect(staleMcpCall(bash, [])).toBe(false);
	});
});
