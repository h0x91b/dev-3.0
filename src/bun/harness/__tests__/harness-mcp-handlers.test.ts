import { describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
	overview: vi.fn(async () => ({ servers: [], baseEnv: [] })),
	save: vi.fn(async () => ({})),
	approve: vi.fn(async () => ({})),
	disable: vi.fn(async () => undefined),
	remove: vi.fn(async () => undefined),
}));
vi.mock("../mcp-store", () => ({ harnessMcpStore: () => store }));

import { harnessMcpHandlers as handlers } from "../../rpc-handlers/harness-mcp";
import { runAsRemoteRpc } from "../../rpc-origin";

describe("MCP server handlers from a remote session (D12)", () => {
	it("refuse what decides what runs, and read no other app's settings", async () => {
		const server = { name: "x", transport: "http" as const, url: "https://example.com/mcp", headers: [] };
		await expect(runAsRemoteRpc(() => handlers.saveHarnessMcpServer({ server }))).rejects.toThrow(/desktop app only/);
		await expect(runAsRemoteRpc(() => handlers.approveHarnessMcpServer({ name: "x", hash: "h" }))).rejects.toThrow(/desktop app only/);
		await runAsRemoteRpc(() => handlers.listHarnessMcpServers());
		expect(store.overview).toHaveBeenCalledWith({ others: false });
		expect(store.save).not.toHaveBeenCalled();
		expect(store.approve).not.toHaveBeenCalled();
	});
});
