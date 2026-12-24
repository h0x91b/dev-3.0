import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { approxTokens, parseHarnessContextManifest } from "../../../shared/harness-context";
import { type ContextManifestInput, contextManifest, isMemoryFile } from "../context-manifest";
import { CONTEXT_FILE, readContextManifest, writeContextManifest } from "../context-store";

const base: ContextManifestInput = {
	runId: "run-1",
	at: "2026-12-21T10:00:00.000Z",
	systemPrompt: "x".repeat(10_000),
	appended: [{ part: "protocol", text: "p".repeat(3_000) }, { part: "user-global", text: "g".repeat(500) }],
	contextFiles: [{ path: "/repo/AGENTS.md", content: "a".repeat(2_000) }],
	skills: [{ name: "tdd", description: "Test first", filePath: "/home/.agents/skills/tdd/SKILL.md", listed: true }],
	tools: [
		{ name: "read", description: "Read a file", parameters: { type: "object" }, exposure: "direct" },
		{ name: "web_fetch", description: "Fetch", exposure: "deferred" },
		{ name: "internal", description: "Hidden", exposure: "hidden" },
		{ name: "unused", description: "Not active", exposure: "direct" },
		{ name: "mcp__github__search", description: "Search GitHub", exposure: "direct" },
	],
	activeTools: ["read", "mcp__github__search"],
	mcpServers: ["github", "quiet-server"],
	subagentRoles: ["worker", "scout"],
	extensions: [{ name: "My extension", path: "/ext/index.ts" }],
	messages: [{ part: "response-style", text: "s".repeat(200) }],
};

describe("contextManifest", () => {
	it("names every part of the system prompt and gives pi's own text the remainder", () => {
		const manifest = contextManifest(base);
		const system = manifest.items.filter((item) => item.section === "system");
		expect(system.map((item) => item.part)).toEqual(["pi-base", "protocol", "user-global", "response-style"]);
		const skillChars = manifest.items.find((item) => item.section === "skills")!.chars;
		expect(system[0].chars).toBe(10_000 - 3_000 - 500 - 2_000 - skillChars);
	});

	it("lists active tools in full, deferred ones as on demand, and drops hidden and inactive ones", () => {
		const tools = contextManifest(base).items.filter((item) => item.section === "tools");
		expect(tools.map((item) => item.name)).toEqual(["read", "web_fetch"]);
		expect(tools[0].chars).toBeGreaterThan(0);
		expect(tools[1]).toMatchObject({ chars: 0, onDemand: true });
	});

	it("groups MCP tools under their server and still lists a server that offered nothing", () => {
		const mcp = contextManifest(base).items.filter((item) => item.section === "mcp");
		expect(mcp).toEqual([
			expect.objectContaining({ name: "mcp__github__search", group: "github" }),
			expect.objectContaining({ name: "quiet-server", group: "quiet-server", chars: 0 }),
		]);
	});

	it("marks skills as loading on use, with their file's size when it can be read", () => {
		const skill = contextManifest({ ...base, fileSize: () => 4_321 }).items.find((item) => item.section === "skills");
		expect(skill).toMatchObject({ name: "tdd", onDemand: true, onDemandChars: 4_321, detail: "Test first" });
	});

	it("files a memory store under memory, and a skipped file with its reason", () => {
		const manifest = contextManifest({
			...base,
			contextFiles: [{ path: "/home/.agents/memory/MEMORY.md", content: "m" }],
			skippedFiles: [{ path: "/home/.agents/AGENTS.md", reason: "EACCES" }],
		});
		expect(manifest.items.filter((item) => item.section === "memory")).toEqual([expect.objectContaining({ name: "MEMORY.md", chars: 1 })]);
		expect(manifest.items.find((item) => item.skipped)).toMatchObject({ section: "instructions", name: "AGENTS.md", skipped: "EACCES" });
		expect(isMemoryFile("/repo/AGENTS.md")).toBe(false);
	});

	it("lists each of the user's own files by name and scope instead of one global row, with skipped files and the cut block", () => {
		const block = "wrapper ".repeat(10);
		const manifest = contextManifest({
			...base,
			appended: [{ part: "protocol", text: "p".repeat(3_000) }, { part: "user-global", text: block + "r".repeat(700) + "c".repeat(300) }],
			userFiles: [
				{ path: "/home/u/.agents/AGENTS.md", content: "c".repeat(300), cutDev3Block: true },
				{ path: "/home/u/.claude/rules/personal-rules.md", content: "r".repeat(700) },
			],
			userDirs: ["/home/u/.agents", "/acct"],
			contextFiles: [{ path: "/acct/AGENTS.md", content: "a".repeat(50) }, { path: "/repo/AGENTS.md", content: "b".repeat(80) }],
			skippedFiles: [{ path: "/repo/CLAUDE.md", reason: "foreign-code" }, { path: "/home/u/.agents/AGENTS.md", reason: "EACCES", scope: "user" }],
		});
		expect(manifest.items.some((item) => item.part === "user-global")).toBe(false);
		expect(manifest.items.filter((item) => item.section === "instructions").map(({ name, scope, chars, skipped, cutDev3Block }) => ({ name, scope, chars, skipped, cutDev3Block }))).toEqual([
			{ name: "AGENTS.md", scope: "user", chars: 300, skipped: undefined, cutDev3Block: true },
			{ name: "personal-rules.md", scope: "user", chars: 700, skipped: undefined, cutDev3Block: undefined },
			{ name: "AGENTS.md", scope: "user", chars: 50, skipped: undefined, cutDev3Block: undefined },
			{ name: "AGENTS.md", scope: "project", chars: 80, skipped: undefined, cutDev3Block: undefined },
			{ name: "CLAUDE.md", scope: "project", chars: 0, skipped: "foreign-code", cutDev3Block: undefined },
			{ name: "AGENTS.md", scope: "user", chars: 0, skipped: "EACCES", cutDev3Block: undefined },
		]);
		// The block's wrapper text is not a file: it stays in pi's base, so the system prompt still adds up.
		const skillChars = manifest.items.find((item) => item.section === "skills")!.chars;
		expect(manifest.items.find((item) => item.part === "pi-base")!.chars).toBe(10_000 - 3_000 - 300 - 700 - 50 - 80 - skillChars);
		const parsed = parseHarnessContextManifest(JSON.parse(JSON.stringify(manifest)));
		expect(parsed?.items.find((item) => item.cutDev3Block)).toMatchObject({ scope: "user", name: "AGENTS.md" });
	});

	it("gives a file from a folder above the task's its own owner, and keeps a skipped link's target (review 2851)", () => {
		const manifest = contextManifest({
			...base,
			userDirs: ["/home/u/.agents", "/acct"],
			taskDir: "/home/u/repo/wt",
			contextFiles: [
				{ path: "/acct/AGENTS.md", content: "a" },
				{ path: "/home/u/AGENTS.md", content: "b" },
				{ path: "/home/u/repo/CLAUDE.md", content: "c" },
				{ path: "/home/u/repo/wt/AGENTS.md", content: "d" },
			],
			skippedFiles: [{ path: "/home/u/repo/wt/CLAUDE.md", reason: "outside-checkout", linkTarget: "/etc/secret.md" }],
		});
		const files = manifest.items.filter((item) => item.section === "instructions");
		expect(files.map(({ path, scope }) => [path, scope])).toEqual([
			["/acct/AGENTS.md", "user"],
			["/home/u/AGENTS.md", "parent"],
			["/home/u/repo/CLAUDE.md", "parent"],
			["/home/u/repo/wt/AGENTS.md", "project"],
			["/home/u/repo/wt/CLAUDE.md", "project"],
		]);
		const parsed = parseHarnessContextManifest(JSON.parse(JSON.stringify(manifest)));
		expect(parsed?.items.find((item) => item.path === "/home/u/AGENTS.md")).toMatchObject({ scope: "parent" });
		expect(parsed?.items.find((item) => item.skipped)).toMatchObject({ linkTarget: "/etc/secret.md" });
	});

	it("counts no listing for a skill the prompt does not name, and shows it only with its state (review 2844 #2)", () => {
		const manifest = contextManifest({
			...base,
			skills: [
				...base.skills,
				{ name: "deploy", description: "Only when the user asks", filePath: "/home/.agents/skills/deploy/SKILL.md", listed: false },
				{ name: "release", description: "Hidden here", filePath: "/home/.agents/skills/release/SKILL.md", listed: false, state: { source: "global", text: "none", hidden: true, load: 90 } },
			],
		});
		const visible = contextManifest(base);
		expect(manifest.items.filter((item) => item.section === "skills").map((item) => [item.name, item.chars > 0])).toEqual([["tdd", true], ["release", false]]);
		expect(parseHarnessContextManifest(JSON.parse(JSON.stringify(manifest)))?.items.find((item) => item.name === "release")?.skill).toEqual({ source: "global", text: "none", hidden: true, load: 90 });
		expect(manifest.items.find((item) => item.part === "pi-base")!.chars).toBe(visible.items.find((item) => item.part === "pi-base")!.chars);
	});

	it("shows an MCP server that failed or is still connecting as such, with its reason (review 2844 #3)", () => {
		const mcp = contextManifest({
			...base,
			mcpServers: ["github", "broken", "slow"],
			mcpProblems: [{ name: "broken", state: "failed", error: "Command not found: /x" }, { name: "slow", state: "pending" }],
		}).items.filter((item) => item.section === "mcp");
		expect(mcp).toEqual([
			expect.objectContaining({ name: "mcp__github__search", group: "github" }),
			{ section: "mcp", name: "broken", group: "broken", chars: 0, mcpState: "failed", detail: "Command not found: /x" },
			{ section: "mcp", name: "slow", group: "slow", chars: 0, mcpState: "pending" },
		]);
		const parsed = parseHarnessContextManifest(JSON.parse(JSON.stringify(contextManifest({ ...base, mcpServers: ["broken"], mcpProblems: [{ name: "broken", state: "failed" }] }))));
		expect(parsed?.items.find((item) => item.name === "broken")).toMatchObject({ mcpState: "failed" });
	});

	it("counts a deferred tool in full once it is active, and as on demand only while it is not (review 2844 #4)", () => {
		const tools = contextManifest({ ...base, activeTools: [...base.activeTools, "web_fetch"] }).items.filter((item) => item.section === "tools");
		const fetch = tools.find((item) => item.name === "web_fetch")!;
		expect(fetch.chars).toBe("web_fetch".length + "Fetch".length);
		expect(fetch.onDemand).toBeUndefined();
		expect(fetch.onDemandChars).toBeUndefined();
	});

	it("redacts the turn's MCP secrets from tool descriptions before clipping them (review 2844 #5)", () => {
		// Built from parts so it reads as a placeholder, not a key.
		const planted = ["sentinel", "mcp", "value"].join("-");
		// The secret straddles the clip point: redacting after the clip would leave its first half behind.
		const description = `${"d".repeat(230)}${planted} trailing`;
		const manifest = contextManifest({ ...base, mcpSecrets: [planted], tools: [{ name: "mcp__github__search", description, exposure: "direct" }] });
		const detail = manifest.items.find((item) => item.name === "mcp__github__search")!.detail!;
		expect(JSON.stringify(manifest)).not.toContain("sentinel");
		expect(detail.startsWith(`${"d".repeat(230)}••••`)).toBe(true);
	});

	it("lists a skill left out as Claude's own under the skill's name, with its reason", () => {
		const path = "/home/.claude/skills/synced/a/docs/SKILL.md";
		const { items } = contextManifest({ ...base, skippedFiles: [{ name: "docs", path, reason: "claude-app-only", scope: "user" }] });
		expect(items.filter((item) => item.skipped)).toEqual([{ section: "instructions", name: "docs", path, scope: "user", chars: 0, skipped: "claude-app-only" }]);
	});

	it("lists subagent roles and extensions", () => {
		const items = contextManifest(base).items;
		expect(items.filter((item) => item.section === "agents").map((item) => item.name)).toEqual(["worker", "scout"]);
		expect(items.filter((item) => item.section === "extensions")).toEqual([expect.objectContaining({ name: "My extension", path: "/ext/index.ts" })]);
	});
});

describe("context store", () => {
	it("round-trips a manifest and reads nothing before the first turn or from a corrupt file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "harness-context-"));
		expect(await readContextManifest(dir)).toBeNull();
		const manifest = contextManifest(base);
		await writeContextManifest(dir, manifest);
		expect(await readContextManifest(dir)).toEqual(manifest);
		writeFileSync(join(dir, CONTEXT_FILE), "{not json");
		expect(await readContextManifest(dir)).toBeNull();
	});
});

describe("parseHarnessContextManifest", () => {
	it("drops items with an unknown section or no name, and clips long text", () => {
		const parsed = parseHarnessContextManifest({
			runId: "r",
			at: "t",
			items: [{ section: "nope", name: "x", chars: 1 }, { section: "tools", chars: 1 }, { section: "tools", name: "ok", chars: -5, detail: "d".repeat(1_000) }],
		});
		expect(parsed?.items).toHaveLength(1);
		expect(parsed?.items[0].chars).toBe(0);
		expect(parsed?.items[0].detail?.length).toBeLessThanOrEqual(240);
		expect(parseHarnessContextManifest({ runId: 1 })).toBeNull();
	});

	it("estimates about four characters per token", () => {
		expect(approxTokens(4_000)).toBe(1_000);
		expect(approxTokens(-1)).toBe(0);
	});
});
