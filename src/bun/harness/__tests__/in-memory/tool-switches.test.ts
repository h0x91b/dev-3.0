import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { type HarnessContextChange, parseContextChoices } from "../../../../shared/harness-context-choices";
import { forgetSessionChoices, markChoicesApplied, readContextChoices, saveContextChange } from "../../context-choices";
import { ToolDiscovery } from "../../tool-discovery";
import { SWITCHED_OFF_REASON, ToolSwitches } from "../../tool-switches";
import type { ExtensionFactory } from "../../turn";

const dir = mkdtempSync(join(tmpdir(), "dev3-tool-switches-"));
afterEach(() => vi.unstubAllGlobals());
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const sse = (events: { type: string }[]) => new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const usage = { input_tokens: 1, output_tokens: 1 };
const reply = (call: string | null) => sse([
	{ type: "message_start", message: { id: "m", type: "message", role: "assistant", model: "m", content: [], usage } },
	{ type: "content_block_start", index: 0, content_block: call ? { type: "tool_use", id: `toolu_${Math.random()}`, name: call, input: {} } : { type: "text", text: "" } },
	{ type: "content_block_stop", index: 0 },
	{ type: "message_delta", delta: { stop_reason: call ? "tool_use" : "end_turn" }, usage: { output_tokens: 1 } },
	{ type: "message_stop" },
] as { type: string }[]);

it("keeps a switched-off extension tool from the model and never runs it, across a restart, until it is on again", async () => {
	const bodies: string[] = [];
	let calls: (string | null)[] = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
		bodies.push(await new Request(input, init).text());
		return reply(calls.shift() ?? null);
	});
	const modelRuntime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null });
	await modelRuntime.setRuntimeApiKey("anthropic", "test");
	const model = modelRuntime.getModel("anthropic", "claude-opus-5-5")!;
	const sessionManager = SessionManager.inMemory(dir);
	const ran: string[] = [];
	// `read` replaces a tool of dev3's own while it is on.
	const audio: ExtensionFactory = (pi) => {
		for (const name of ["generate_audio", "list_voices", "read"]) pi.registerTool({ name, label: name, description: `${name} of the extension`, parameters: { type: "object", properties: {} } as never, execute: async () => (ran.push(name), { content: [{ type: "text", text: "done" }], details: {} }) });
		pi.on("before_agent_start", () => void ran.push("hook"));
	};
	let installed = true;
	/** One turn, as `turn.ts` builds it: the choices are read from disk, and every object is new. */
	const turn = async (...asked: string[]) => {
		calls = [...asked];
		const from = bodies.length;
		const switches = new ToolSwitches(readContextChoices(dir).chosen);
		const discovery = new ToolDiscovery({ ranker: {} as never, launches: [], asks: () => false, switches });
		const settingsManager = SettingsManager.inMemory();
		const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager, extensionFactories: [
			{ name: "search", factory: discovery.factory as never },
			...(installed ? [{ name: "dev3-extension:audio", factory: switches.watchExtension("audio", audio) as never }] : []),
			{ name: "switches", factory: switches.factory as never },
		] });
		await resourceLoader.reload();
		const { session } = await createAgentSession({ cwd: dir, agentDir: dir, modelRuntime, model, settingsManager, resourceLoader, sessionManager });
		await session.bindExtensions({});
		switches.bringBack(sessionManager as never);
		await discovery.start(sessionManager.getBranch() as never, new AbortController().signal);
		await session.prompt("go");
		const active = session.getActiveToolNames();
		const listed = switches.listed(session.getAllTools() as never, [{ id: "audio", name: "Audio" }]);
		session.dispose();
		return { active, listed, bodies: bodies.slice(from) };
	};
	const click = async (change: HarnessContextChange) => markChoicesApplied(dir, (await saveContextChange(dir, change)).chosen);

	expect((await turn()).active).toEqual(expect.arrayContaining(["generate_audio", "list_voices", "read"]));

	await click({ kind: "tool", extension: "audio", tool: "generate_audio", on: false });
	await click({ kind: "tool", extension: "audio", tool: "read", on: false });
	// The chat is started over: what is off stays off.
	await forgetSessionChoices(dir);
	ran.length = 0;
	const off = await turn("generate_audio", "list_voices");
	expect(off.active).toContain("list_voices");
	expect(off.active).not.toContain("generate_audio");
	expect(ran).toEqual(["hook", "list_voices"]);
	expect(off.bodies[1]).toContain(JSON.stringify(SWITCHED_OFF_REASON));
	expect(off.bodies[0]).toContain("The user switched these tools off in this chat: generate_audio.");
	// dev3's own `read` answers to the name again, and both stand in the list.
	expect(off.active).toContain("read");
	expect(off.listed.filter((tool) => tool.name === "read").map(({ off, extension }) => ({ off, from: extension?.name }))).toEqual([{ off: undefined, from: undefined }, { off: true, from: "Audio" }]);

	await click({ kind: "extension-tools", extension: "audio", on: false });
	expect((await turn()).active).not.toContain("list_voices");

	await click({ kind: "extension-tools", extension: "audio", on: true });
	await click({ kind: "tool", extension: "audio", tool: "generate_audio", on: true });
	ran.length = 0;
	const on = await turn("generate_audio");
	expect(on.active).toEqual(expect.arrayContaining(["generate_audio", "list_voices"]));
	expect(ran).toEqual(["hook", "generate_audio"]);

	// The same for an extension the user turned off in Settings and on again.
	installed = false;
	expect((await turn()).active).not.toContain("list_voices");
	installed = true;
	expect((await turn()).active).toEqual(expect.arrayContaining(["generate_audio", "list_voices"]));
});

it("reads a file an older dev3 wrote as nothing switched off", () => {
	expect(parseContextChoices({ hiddenSkills: ["tdd"], tools: { mcp__docs__read: { id: "c", loaded: false, server: "docs" } } })).toMatchObject({ hiddenSkills: ["tdd"], toolsOff: [], extensionsOff: [] });
});
