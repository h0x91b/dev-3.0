import { describe, expect, it } from "vitest";
import { type ContextManifestInput, contextManifest } from "../context-manifest";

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
	extensions: [{ id: "mine", name: "My extension", path: "/ext/index.ts" }],
	messages: [{ part: "response-style", text: "s".repeat(200) }],
};

describe("contextManifest", () => {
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
});

