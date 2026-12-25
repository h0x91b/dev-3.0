import { describe, expect, it, vi } from "vitest";
import { getAgentDirLiveModels, parseOmpModels, parsePiModelList, type AgentDirLiveModelDeps } from "../agent-dir-live-models";

const codex = [{ provider: "openai-codex", identityKey: null, orgName: null }];
const listing = {
	models: [
		{ provider: "cerebras", kind: "chat", id: "zai-glm-4.7", selector: "cerebras/zai-glm-4.7", name: "GLM 4.7" },
		{ provider: "openai-codex", kind: "chat", id: "gpt-5.6-luna", selector: "openai-codex/gpt-5.6-luna", name: "GPT-5.6 Luna" },
		{ provider: "openai-codex", kind: "chat", id: "gpt-6.1-sol", selector: "openai-codex/gpt-6.1-sol", name: "GPT-6.1 Sol" },
		{ provider: "openai-codex", kind: "image", id: "img", selector: "openai-codex/img", name: "Image" },
	],
};

function deps(overrides: Partial<AgentDirLiveModelDeps> = {}): AgentDirLiveModelDeps {
	return {
		resolveAgentDir: vi.fn(async () => `/acct/${Math.random()}`),
		listLogins: vi.fn(async () => codex),
		listModels: vi.fn(async () => parseOmpModels(listing)),
		readDefaultModel: vi.fn(async () => null),
		now: () => 0,
		...overrides,
	};
}

describe("agent-dir live models (pi)", () => {
	const table = [
		"provider    model                              context  max-out  thinking  images",
		"openrouter  ~anthropic/claude-opus-latest      1M       128K     yes       yes",
		"groq        openai/gpt-oss-120b                131K     65.5K    yes       no",
		"",
	].join("\n");
	const openrouter = [{ provider: "openrouter", identityKey: null, orgName: null, authType: "api_key" as const }];

	it("keeps only the account's own providers, never one an env key adds", async () => {
		const d = deps({ listLogins: vi.fn(async () => openrouter), listModels: vi.fn(async () => parsePiModelList(table)) });
		const result = await getAgentDirLiveModels("pi", "p1", {}, d);
		expect(result.status === "resolved" && result.models.map((m) => m.provider)).toEqual(["openrouter"]);
	});
});
