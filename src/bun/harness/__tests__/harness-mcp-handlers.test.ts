import { describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
	overview: vi.fn(async () => ({ servers: [], baseEnv: [] })),
	save: vi.fn(async () => ({})),
	approve: vi.fn(async () => ({})),
	disable: vi.fn(async () => undefined),
	remove: vi.fn(async () => undefined),
	discover: vi.fn(async () => ({ found: [], unreadable: [] })),
	importCandidates: vi.fn(async () => ({ candidates: [], unreadable: [] })),
	importServers: vi.fn(async () => []),
}));
vi.mock("../mcp-store", () => ({ harnessMcpStore: () => store }));

import { harnessMcpHandlers as handlers } from "../../rpc-handlers/harness-mcp";
import { runAsRemoteRpc } from "../../rpc-origin";

describe("MCP server handlers from a remote session (D12)", () => {
	it("refuse what decides what runs: add, import and turn on", async () => {
		const server = { name: "x", transport: "http" as const, url: "https://example.com/mcp", headers: [] };
		await expect(runAsRemoteRpc(() => handlers.saveHarnessMcpServer({ server }))).rejects.toThrow(/desktop app only/);
		await expect(runAsRemoteRpc(() => handlers.approveHarnessMcpServer({ name: "x", hash: "h" }))).rejects.toThrow(/desktop app only/);
		await expect(runAsRemoteRpc(() => handlers.discoverHarnessMcpServers())).rejects.toThrow(/desktop app only/);
		await expect(runAsRemoteRpc(() => handlers.listHarnessMcpImports())).rejects.toThrow(/desktop app only/);
		await expect(runAsRemoteRpc(() => handlers.importHarnessMcpServers({ keys: ["cursor:x"] }))).rejects.toThrow(/desktop app only/);
		expect(store.save).not.toHaveBeenCalled();
		expect(store.approve).not.toHaveBeenCalled();
		expect(store.discover).not.toHaveBeenCalled();
		expect(store.importCandidates).not.toHaveBeenCalled();
		expect(store.importServers).not.toHaveBeenCalled();
	});

	it("still let it list, switch a server off and remove it", async () => {
		await runAsRemoteRpc(() => handlers.listHarnessMcpServers());
		await runAsRemoteRpc(() => handlers.disableHarnessMcpServer({ name: "x" }));
		await runAsRemoteRpc(() => handlers.removeHarnessMcpServer({ name: "x" }));
		expect(store.disable).toHaveBeenCalledWith("x");
		expect(store.remove).toHaveBeenCalledWith("x");
	});

	it("allow all of it from the desktop app", async () => {
		await handlers.approveHarnessMcpServer({ name: "x", hash: "h" });
		expect(store.approve).toHaveBeenCalledWith("x", "h");
	});
});
