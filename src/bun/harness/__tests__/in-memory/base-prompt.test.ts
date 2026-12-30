import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import * as pi from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { basePromptExtension } from "../../base-prompt";

it("shares the Anthropic cache prefix across checkouts without sharing their working directory", async () => {
	const root = mkdtempSync(join(tmpdir(), "dev3-prefix-"));
	const requests: { system: { text: string; cache_control?: unknown }[] }[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push(JSON.parse(await new Request(input, init).text()));
		return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "offline" } }), { status: 400 });
	});
	try {
		const modelRuntime = await pi.ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null });
		await modelRuntime.setRuntimeApiKey("anthropic", "test");
		const model = modelRuntime.getModel("anthropic", "claude-opus-5-5")!;
		for (const name of ["first", "second"]) {
			const cwd = join(root, name);
			const skill = join(cwd, ".agents", "skills", "check");
			mkdirSync(skill, { recursive: true });
			writeFileSync(join(skill, "SKILL.md"), "---\nname: check\ndescription: Check the invoice\n---\nDetails");
			writeFileSync(join(cwd, "AGENTS.md"), "Protect the invoice");
			const settingsManager = pi.SettingsManager.inMemory();
			const resourceLoader = new pi.DefaultResourceLoader({ cwd, agentDir: root, settingsManager, extensionFactories: [
				{ name: "base", factory: basePromptExtension(pi, cwd) },
				{ name: "skills", factory: (api) => {
					api.registerTool({ name: "skill_load", label: "Load", description: "Load", parameters: { type: "object", properties: {} } as never, execute: async () => ({ content: [], details: {} }) });
				} },
			] });
			await resourceLoader.reload();
			const { session } = await pi.createAgentSession({ cwd, agentDir: root, modelRuntime, model, settingsManager, resourceLoader, sessionManager: pi.SessionManager.inMemory(cwd) });
			try { await session.prompt("one"); } finally { session.dispose(); }
		}
		expect(requests).toHaveLength(2);
		const [a, b] = requests.map(({ system }) => system);
		expect(a[0].cache_control).toBeDefined();
		expect(a[0].text).toContain("Protect the invoice");
		expect(a[0].text).toContain("Check the invoice");
		expect(a[0]).toEqual(b[0]);
		expect(a[1].text).toContain(join(root, "first").replaceAll("\\", "/"));
		expect(b[1].text).toContain(join(root, "second").replaceAll("\\", "/"));
	} finally {
		vi.unstubAllGlobals();
		rmSync(root, { recursive: true, force: true });
	}
});
