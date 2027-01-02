import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AssistantMessage, InMemoryCredentialStore, type ToolResultMessage } from "@earendil-works/pi-ai";
import * as pi from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { basePromptExtension } from "../../base-prompt";
import { resumeBatch } from "../../planned-restart";
import { sideQuestions } from "../../side-question";

const roots: string[] = [];
afterEach(() => {
	vi.unstubAllGlobals();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function offline() {
	const root = mkdtempSync(join(tmpdir(), "dev3-prefix-"));
	roots.push(root);
	const requests: { system: { text: string; cache_control?: unknown }[]; messages: unknown[] }[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		requests.push(JSON.parse(await new Request(input, init).text()));
		return new Response(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "offline" } }), { status: 400 });
	});
	const modelRuntime = await pi.ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null });
	await modelRuntime.setRuntimeApiKey("anthropic", "test");
	const model = modelRuntime.getModel("anthropic", "claude-opus-5-5")!;
	let id: string | undefined;
	const ask = sideQuestions(modelRuntime, () => id);
	const open = async (name: string, readme = pi.getReadmePath()) => {
		const cwd = join(root, name);
		const skill = join(cwd, ".agents", "skills", "check");
		mkdirSync(skill, { recursive: true });
		writeFileSync(join(skill, "SKILL.md"), "---\nname: check\ndescription: Check the invoice\n---\nDetails");
		writeFileSync(join(cwd, "AGENTS.md"), "Protect the invoice");
		const settingsManager = pi.SettingsManager.inMemory();
		const resourceLoader = new pi.DefaultResourceLoader({ cwd, agentDir: root, settingsManager, extensionFactories: [
			{ name: "base", factory: basePromptExtension({ ...pi, getReadmePath: () => readme }) },
			{ name: "skills", factory: (api) => {
				api.registerTool({ name: "skill_load", label: "Load", description: "Load", parameters: { type: "object", properties: {} } as never, execute: async () => ({ content: [], details: {} }) });
			} },
		] });
		await resourceLoader.reload();
		const { session } = await pi.createAgentSession({ cwd, agentDir: root, modelRuntime, model, settingsManager, resourceLoader, sessionManager: pi.SessionManager.inMemory(cwd) });
		id = session.sessionId;
		return session;
	};
	return { open, root, requests, ask };
}

it("shares the Anthropic cache prefix across checkouts without sharing their working directory", async () => {
	const { open, root, requests } = await offline();
	for (const name of ["first", "second"]) {
		const session = await open(name);
		try { await session.prompt("one"); } finally { session.dispose(); }
	}
	const [a, b] = requests.map(({ system }) => system);
	expect(a[0].cache_control).toBeDefined();
	expect(a[0].text).toContain("Protect the invoice");
	expect(a[0].text).toContain("Check the invoice");
	expect(a[0]).toEqual(b[0]);
	expect(a[1].text).toContain(join(root, "first").replaceAll("\\", "/"));
	expect(b[1].text).toContain(join(root, "second").replaceAll("\\", "/"));
});

it("omits missing engine docs without caching the checkout path", async () => {
	const { open, root, requests } = await offline();
	const readme = join(root, "README.md");
	for (const name of ["packaged", "partial", "complete"]) {
		if (name === "partial") writeFileSync(readme, "Pi");
		if (name === "complete") for (const dir of ["docs", "examples"]) mkdirSync(join(root, dir));
		const session = await open(name, readme);
		try { await session.prompt("one"); } finally { session.dispose(); }
	}
	const [packaged, partial, complete] = requests.map(({ system }) => system);
	expect(packaged[0].cache_control).toBeDefined();
	expect(packaged[0]).toEqual(partial[0]);
	expect(packaged[1].text).toContain(join(root, "packaged").replaceAll("\\", "/"));
	for (const system of [packaged, partial]) {
		expect(system.map(({ text }) => text).join("")).not.toMatch(/dev3_pi_readme|README|docs\/|examples\//);
	}
	expect(complete[0].text).not.toContain(readme);
	expect(complete[1].text).toContain(readme);
});

it("keeps the same cached system blocks for the side request that files a reply", async () => {
	const { open, requests, ask } = await offline();
	const session = await open("chat");
	try {
		await session.prompt("one");
		const answer = session.messages.find((m) => m.role === "assistant")!;
		await ask(answer, "Which topic?", new AbortController().signal, () => {});
		expect(requests[1].system).toEqual(requests[0].system);
	} finally { session.dispose(); }
});

it("does not send the project instructions a second time after a planned restart", async () => {
	const { open, requests } = await offline();
	const session = await open("chat");
	try {
		await session.prompt("one");
		const answer = session.messages.find((m) => m.role === "assistant")!;
		const batch: (AssistantMessage | ToolResultMessage)[] = [
			{ ...answer, stopReason: "toolUse", content: [{ type: "toolCall", id: "abc", name: "read", arguments: { path: "notes" } }] },
			{ role: "toolResult", toolCallId: "abc", toolName: "read", content: [{ type: "text", text: "done" }], isError: false, timestamp: Date.now() },
		];
		session.agent.state.messages.push(...batch);
		for (const message of batch) session.sessionManager.appendMessage(message);
		await resumeBatch(session, new AbortController().signal, session.agent.prepareNextTurnWithContext, {}, pi);
		expect(requests[1].system).toEqual(requests[0].system);
		expect(JSON.stringify(requests[1].messages)).not.toContain("Protect the invoice");
	} finally { session.dispose(); }
});
