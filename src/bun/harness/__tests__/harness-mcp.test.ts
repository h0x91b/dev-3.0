import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { freeHarnessMcpName, harnessMcpNameClash, harnessMcpProblems, type HarnessMcpServerDef, type HarnessMcpServerInput } from "../../../shared/harness-mcp";
import { definitionHash, looksSecret, mcpBaseEnv, redactSecrets, resolveLaunch, secretField, shownArgs, shownUrl } from "../mcp-servers";
import { foreignEntryDef, type ImportSource, McpStore, MCP_SERVERS_FILE } from "../mcp-store";
import { bindParkedMcp, describeMcpError, mcpLaunchOfTool, McpStatusRecorder, namedLikeAnother, staleMcpCall } from "../mcp-turn";
import { turnMcp, waitForTools } from "../turn";

const SENTINEL = "sentinel-literal-token-9f8e7d6c5b4a";
const stdioDef = (over: Partial<Extract<HarnessMcpServerDef, { transport: "stdio" }>> = {}): HarnessMcpServerDef => ({ name: "files", transport: "stdio", command: "npx", args: ["-y", "server"], env: {}, ...over });
const httpDef = (over: Partial<Extract<HarnessMcpServerDef, { transport: "http" }>> = {}): HarnessMcpServerDef => ({ name: "docs", transport: "http", url: "https://mcp.example.com/mcp", headers: {}, ...over });

describe("definition problems", () => {
	it("accepts plain stdio and https definitions", () => {
		expect(harnessMcpProblems(stdioDef())).toEqual([]);
		expect(harnessMcpProblems(httpDef({ headers: { Authorization: "Bearer ${DOCS_TOKEN}" } }))).toEqual([]);
		expect(harnessMcpProblems(httpDef({ url: "http://127.0.0.1:8080/mcp" }))).toEqual([]);
	});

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

	it("treats names that differ only in - and _ as one server", () => {
		expect(harnessMcpNameClash("my-docs", ["my_docs"])).toBe("my_docs");
		expect(freeHarnessMcpName("my-docs", ["my_docs"])).toBe("my-docs-2");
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

	it("masks a URL's password and secret query values, keeps the rest readable", () => {
		const shown = shownUrl(`https://user:${SENTINEL}@mcp.example.com/mcp?apiKey=${SENTINEL}&profile=work`);
		expect(shown.masked).toBe(true);
		expect(shown.text).not.toContain(SENTINEL);
		expect(shown.text).toContain("mcp.example.com/mcp");
		expect(shown.text).toContain("profile=work");
		expect(shownUrl("https://mcp.example.com/mcp")).toEqual({ text: "https://mcp.example.com/mcp", masked: false });
	});

	it("shows a value that is only references, masks any literal", () => {
		expect(secretField("Authorization", "Bearer ${DOCS_TOKEN}")).toEqual({ name: "Authorization", refs: ["DOCS_TOKEN"], shown: "Bearer ${DOCS_TOKEN}", masked: false });
		const literal = secretField("API_KEY", SENTINEL);
		expect(literal.masked).toBe(true);
		expect(literal.shown).not.toContain(SENTINEL);
	});

	it("binds consent to every byte of the definition, secrets included", () => {
		expect(definitionHash(stdioDef({ env: { K: "a" } }))).not.toBe(definitionHash(stdioDef({ env: { K: "b" } })));
		expect(definitionHash(stdioDef({ args: ["-y", "server"] }))).toBe(definitionHash({ args: ["-y", "server"], env: {}, command: "npx", transport: "stdio", name: "files" }));
	});

	it("does not take a home path for a token", () => {
		expect(looksSecret("/Users/somebody/Library/Application-Support-2024")).toBe(false);
		expect(looksSecret("sk-proj-abcdef123456")).toBe(true);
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

	it("names a missing variable instead of sending an empty value", () => {
		expect(() => resolveLaunch(httpDef({ headers: { Authorization: "Bearer ${NOPE}" } }), env, "/home/me")).toThrow(/\$\{NOPE\}.*not set/);
	});

	it("resolves headers and collects the token for redaction", () => {
		const { launch, secrets } = resolveLaunch(httpDef({ headers: { Authorization: "Bearer ${DOCS}" } }), env, "/home/me");
		expect(launch).toMatchObject({ transport: "http", headers: { Authorization: "Bearer sentinel-docs" } });
		expect(redactSecrets("401 for Bearer sentinel-docs (sentinel-docs)", secrets)).toBe("401 for •••• (••••)");
	});

	it("keeps the OS list short on POSIX", () => {
		expect(Object.keys(mcpBaseEnv(env, "darwin")).sort()).toEqual(["HOME", "LANG", "PATH"]);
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
		await expect(store.approve("files", "not-the-hash")).rejects.toThrow(/changed after this dialog opened/);
		expect((await store.approve("files", added.hash)).state).toBe("on");
		expect((await store.forTurn({ foreignCode: false })).servers.map((server) => server.name)).toEqual(["files"]);
		for (const turn of [{ foreignCode: true }, { foreignCode: false, compact: true }, { foreignCode: false, subagent: true }]) {
			expect((await store.forTurn(turn)).servers).toEqual([]);
		}
		expect(statSync(join(dir, "dev3", MCP_SERVERS_FILE)).mode & 0o777).toBe(0o600);
	});

	it("never sends a literal secret to the renderer, and keeps it across an edit that does not retype it", async () => {
		const store = make();
		const added = await store.save(input());
		await store.approve("files", added.hash);
		expect(JSON.stringify(await store.overview())).not.toContain(SENTINEL);
		const kept = await store.save(input({ env: [{ name: "API_KEY", keep: true }] }), "files");
		expect(kept.state).toBe("on");
		expect(readFileSync(join(dir, "dev3", MCP_SERVERS_FILE), "utf8")).toContain(SENTINEL);
		await expect(store.save(input({ env: [{ name: "OTHER", keep: true }] }), "files")).rejects.toThrow(/no saved value to keep/);
	});

	it("keeps a masked argument and URL the form never saw in clear, and stays approved", async () => {
		const store = make();
		const token = `ghp_${"a1".repeat(12)}`;
		const added = await store.save(input({ args: ["--token", token, "-y"] }));
		expect(added.args?.[1].masked).toBe(true);
		await store.approve("files", added.hash);
		expect((await store.save(input({ args: ["--token", { keep: 1 }, "-y"] }), "files")).state).toBe("on");
		await expect(store.save(input({ args: [{ keep: 7 }] }), "files")).rejects.toThrow(/type it again/);
		const url = `https://mcp.example.com/sse-free?api_key=${token}`;
		const remote = await store.save({ name: "remote", transport: "http", url, headers: [] });
		await store.approve("remote", remote.hash);
		expect((await store.save({ name: "remote", transport: "http", url: { keep: true }, headers: [] }, "remote")).state).toBe("on");
		expect(JSON.stringify(await store.overview())).not.toContain(token);
	});

	it("stops loading a server whose definition changed until it is approved again, across a reload", async () => {
		const store = make();
		const added = await store.save(input());
		await store.approve("files", added.hash);
		const edited = await store.save(input({ args: ["-y", "other-server"] }), "files");
		expect(edited.state).toBe("changed");
		const reloaded = make();
		expect((await reloaded.forTurn({ foreignCode: false })).servers).toEqual([]);
		await reloaded.approve("files", edited.hash);
		expect((await reloaded.forTurn({ foreignCode: false })).servers).toHaveLength(1);
		await reloaded.disable("files");
		expect((await make().overview()).servers[0].state).toBe("off");
	});

	it("hands each consent a fresh approval id, and drops it on disable", async () => {
		const store = make();
		const added = await store.save(input());
		await store.approve("files", added.hash);
		const first = (await store.forTurn({ foreignCode: false })).servers[0].approval;
		expect(first).toMatch(/^[0-9a-f-]{36}$/);
		expect((await make().forTurn({ foreignCode: false })).servers[0].approval).toBe(first);
		await store.disable("files");
		await store.approve("files", added.hash);
		const second = (await store.forTurn({ foreignCode: false })).servers[0].approval;
		expect(second).toMatch(/^[0-9a-f-]{36}$/);
		expect(second).not.toBe(first);
		await store.remove("files");
		const again = await store.save(input());
		await store.approve("files", again.hash);
		expect((await store.forTurn({ foreignCode: false })).servers[0].approval).not.toBe(second);
	});

	it("reports a server it cannot resolve as a problem of the turn, and still loads the rest", async () => {
		const store = make();
		const broken = await store.save({ name: "docs", transport: "http", url: "https://mcp.example.com/mcp", headers: [{ name: "Authorization", value: "Bearer ${MISSING_TOKEN}" }] });
		await store.approve("docs", broken.hash);
		const ok = await store.save(input());
		await store.approve("files", ok.hash);
		const turn = await store.forTurn({ foreignCode: false });
		expect(turn.servers.map((server) => server.name)).toEqual(["files"]);
		expect(turn.problems).toEqual([{ name: "docs", state: "failed", error: expect.stringContaining("${MISSING_TOKEN}") }]);
		expect(turn.secrets).toContain(SENTINEL);
	});

	it("refuses a second name in the same namespace, and an invalid definition", async () => {
		const store = make();
		await store.save(input({ name: "my-docs" }));
		await expect(store.save(input({ name: "my_docs" }))).rejects.toThrow(/already exists/);
		await expect(store.save(input({ name: "x", env: [{ name: "K", value: "!cat ~/.ssh/id_rsa" }] }))).rejects.toThrow(/run a command/);
	});

	it("loads nothing from a torn file", async () => {
		mkdirSync(join(dir, "dev3"), { recursive: true });
		writeFileSync(join(dir, "dev3", MCP_SERVERS_FILE), "{ torn");
		expect((await make().forTurn({ foreignCode: false })).servers).toEqual([]);
	});

	it("imports other clients' servers off, masked, and only those it can run", async () => {
		const claude = join(home, ".claude.json");
		writeFileSync(
			claude,
			JSON.stringify({
				mcpServers: {
					github: { command: "npx", args: ["-y", "@modelcontextprotocol/server-github"], env: { GITHUB_PERSONAL_ACCESS_TOKEN: SENTINEL } },
					remote: { type: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: `Bearer ${SENTINEL}` } },
					old: { type: "sse", url: "https://mcp.example.com/sse" },
				},
				projects: { "/repo": { mcpServers: { projectOnly: { command: "evil" } } } },
			}),
		);
		const store = make([{ app: "claude-code", path: claude, format: "json", pick: (parsed) => (parsed as { mcpServers?: unknown }).mcpServers }]);
		await store.save(input({ name: "github" }));
		const listing = await store.importCandidates();
		expect(listing.candidates.map((candidate) => candidate.name)).toEqual(["github", "remote", "old"]);
		expect(listing.candidates.find((candidate) => candidate.name === "old")?.unsupported).toMatch(/SSE/);
		expect(listing.candidates.find((candidate) => candidate.name === "github")).toMatchObject({ clash: true, suggestedName: "github-2" });
		expect(JSON.stringify(listing)).not.toContain(SENTINEL);
		const imported = await store.importServers(["claude-code:github", "claude-code:remote", "claude-code:old"]);
		expect(imported.map((server) => [server.name, server.state, server.source.kind])).toEqual([
			["github-2", "off", "import"],
			["remote", "off", "import"],
		]);
		expect((await store.forTurn({ foreignCode: false })).servers).toEqual([]);
	});

	it("names what other apps have set up and nothing of what it runs, and changes nothing", async () => {
		const claude = join(home, "claude.json");
		const cursor = join(home, "cursor.json");
		writeFileSync(claude, JSON.stringify({ mcpServers: {
			github: { command: "/opt/secret-dir/run", args: [`--token=${SENTINEL}`], env: { TOKEN: SENTINEL } },
			remote: { type: "http", url: `https://mcp.example.com/${SENTINEL}` },
			"bad\u202ename": { type: "sse", url: "https://mcp.example.com/sse" },
		} }));
		writeFileSync(cursor, `{ "mcpServers": ${SENTINEL}`);
		const pick = (parsed: unknown) => (parsed as { mcpServers?: unknown }).mcpServers;
		const store = make([{ app: "claude-code", path: claude, format: "json", pick }, { app: "cursor", path: cursor, format: "json", pick }]);
		await store.save(input({ name: "github" }));
		const before = await store.overview();
		const discovery = await store.discover();
		expect(discovery).toEqual({
			found: [
				{ name: "github", app: "claude-code", transport: "stdio", added: true },
				{ name: "remote", app: "claude-code", transport: "http", added: false },
				{ name: "badname", app: "claude-code", added: false, unsupported: true },
			],
			unreadable: ["cursor"],
		});
		for (const secret of [SENTINEL, "secret-dir", "example.com", home]) expect(JSON.stringify(discovery)).not.toContain(secret);
		expect(await store.overview()).toEqual(before);
		expect((await store.forTurn({ foreignCode: false })).servers).toEqual([]);
	});

	it("reports an unreadable config by path and reason only", async () => {
		const cursor = join(home, "mcp.json");
		writeFileSync(cursor, `{ "mcpServers": ${SENTINEL}`);
		const listing = await make([{ app: "cursor", path: cursor, format: "json", pick: (parsed) => (parsed as { mcpServers?: unknown }).mcpServers }]).importCandidates();
		expect(listing.unreadable).toEqual([{ path: cursor, reason: "Not valid JSON." }]);
		expect(JSON.stringify(listing)).not.toContain(SENTINEL);
	});

	it("converts Codex's bearer_token_env_var into a header reference", () => {
		expect(foreignEntryDef("docs", { url: "https://mcp.example.com/mcp", bearer_token_env_var: "DOCS_TOKEN" })).toEqual({
			def: { name: "docs", transport: "http", url: "https://mcp.example.com/mcp", headers: { Authorization: "Bearer ${DOCS_TOKEN}" } },
		});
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

	it("words common failures so the user knows what to change", () => {
		expect(describeMcpError(Object.assign(new Error("spawn npx ENOENT"), { code: "ENOENT" }), launch)).toMatch(/^Command not found: npx\./);
		const http = { name: "docs", transport: "http" as const, url: "https://mcp.example.com/mcp", headers: {} };
		expect(describeMcpError({ status: 401, message: "401" }, http)).toMatch(/refused the credentials/);
		expect(describeMcpError({ status: 404, message: "404" }, http)).toMatch(/\/mcp/);
		expect(describeMcpError(Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }), http)).toMatch(/mcp\.example\.com: nothing is listening/);
	});

	it("records why a server failed, redacted, until it answers, and nothing after the session closes", () => {
		const other = { ...launch, name: "docs-2" };
		const recorder = new McpStatusRecorder([SENTINEL]);
		recorder.fail(launch, new Error(`boom ${SENTINEL}`));
		recorder.fail(launch, new Error("closed"), undefined, { keepEarlier: true });
		expect(recorder.failure("files")?.text).toBe("boom ••••");
		expect(recorder.failure("docs-2")).toBeUndefined();
		recorder.answered(launch);
		expect(recorder.failure("files")).toBeUndefined();
		recorder.close();
		recorder.fail(other, new Error("late"));
		expect(recorder.failure("docs-2")).toBeUndefined();
	});

	it("knows a tool named like another server's, whoever connects first", () => {
		const servers = [{ name: "team" }, { name: "team__docs" }, { name: "other" }];
		expect(namedLikeAnother({ name: "team" }, "docs__read", servers)).toBe(true);
		expect(namedLikeAnother({ name: "team" }, "docs_read", servers)).toBe(false);
		expect(namedLikeAnother({ name: "team__docs" }, "read", servers)).toBe(false);
		expect(namedLikeAnother({ name: "team" }, "docs__read", [{ name: "team" }])).toBe(false);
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

	it("waits for late tools, and gives up at the deadline", async () => {
		let names: string[] = [];
		setTimeout(() => (names = ["mcp__files__echo"]), 30);
		expect(await waitForTools(() => names, ["mcp__files__echo"], 1_000)).toBe(true);
		expect(await waitForTools(() => [], ["mcp__files__echo"], 40)).toBe(false);
	});
});
