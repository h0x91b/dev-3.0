import { describe, expect, it } from "vitest";
import { findAgentConfig, liveModelConfigId } from "../../shared/agent-live-models";
import type { CodingAgent } from "../../shared/types";

const agent: CodingAgent = {
	id: "builtin-omp",
	name: "Oh My Pi",
	baseCommand: "omp",
	configurations: [
		{ id: "omp-default", name: "Default" },
		{ id: "omp-yolo-high", name: "Bypass (High)", modeLabel: "Bypass · High", permissionMode: "bypassPermissions" },
		{ id: "pinned", name: "Pinned", model: "x/y" },
	],
	defaultConfigId: "omp-default",
};


describe("live model config ids", () => {
	it("resolves a live id to its preset with the model swapped in", () => {
		const config = findAgentConfig(agent, liveModelConfigId("omp-yolo-high", "openai-codex/gpt-6.1-sol"));
		expect(config).toMatchObject({ model: "openai-codex/gpt-6.1-sol", permissionMode: "bypassPermissions", modeLabel: "Bypass · High" });
	});
});

