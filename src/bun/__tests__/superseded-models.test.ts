import { describe, expect, it } from "vitest";
import { DEFAULT_AGENTS, type CodingAgent } from "../../shared/types";
import { offeredConfigurations } from "../../shared/superseded-models";
import { findConfig } from "../agents";

const agent = (id: string) => DEFAULT_AGENTS.find((a) => a.id === id)!;
const claude = agent("builtin-claude");
const codex = agent("builtin-codex");

describe("offeredConfigurations", () => {
	it("still launches a hidden preset as itself, with its own model and permissions", () => {
		for (const owner of [claude, codex]) {
			const offered = new Set(offeredConfigurations(owner));
			const hidden = owner.configurations.filter((c) => !offered.has(c));
			expect(hidden.length).toBeGreaterThan(0);
			for (const config of hidden) expect(findConfig(owner, config.id)).toBe(config);
		}
	});

	it("keeps the user's own presets, and a built-in one moved to another model", () => {
		const own: CodingAgent = {
			...claude,
			configurations: [
				{ id: "mine", name: "Mine", model: "claude-opus-5[1m]" },
				{ ...claude.configurations.find((c) => c.id === "claude-auto-opus5-xhigh")!, model: "claude-custom" },
				{ ...claude.configurations.find((c) => c.id === "claude-plan-opus56")!, model: "claude-opus-4-8[1m]" },
			],
		};
		expect(offeredConfigurations(own)).toEqual(own.configurations);
	});
});
