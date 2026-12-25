import type { ILink, ILinkProvider, Terminal } from "ghostty-web";
import type { Context } from "cordis";
import { getAppRoot } from "../../plugins/root";
import { resetPluginsForTests } from "../../plugins/runtime";
import { installTerminalLinks, type TerminalLinksHandle } from "../host";
import { getTerminalLinksRegistry, type TerminalLinkEnv, type TerminalLinkInstance, type TerminalLinkProviderDef } from "../registry";

vi.mock("../../rpc", () => ({ api: { request: {} } }));

function link(text: string): ILink {
	return { text, range: { start: { x: 0, y: 0 }, end: { x: 1, y: 0 } }, activate: () => {} };
}

function fakeEnv() {
	const registered: ILinkProvider[] = [];
	const term = {
		registerLinkProvider: (provider: ILinkProvider) => registered.push(provider),
		buffer: { active: { getLine: () => undefined, length: 0 } },
		rows: 24,
	} as unknown as Terminal;
	const env: TerminalLinkEnv = {
		term,
		container: document.createElement("div"),
		taskId: "t1",
		projectId: "p1",
		t: () => ((key: string) => key) as never,
		osc8UriFor: () => undefined,
		requestUnderlineRedraw: vi.fn(),
	};
	return { env, registered };
}

function provider(id: string, order: number, instance: Partial<TerminalLinkInstance>, extra: Partial<TerminalLinkProviderDef> = {}) {
	const create = vi.fn(() => instance as TerminalLinkInstance);
	return { def: { id, order, create, ...extra } as TerminalLinkProviderDef, create };
}

function linksAt(composite: ILinkProvider, y = 0): Promise<string[] | undefined> {
	return new Promise((resolve) => composite.provideLinks(y, (links) => resolve(links?.map((l) => l.text))));
}

function answering(texts: string[], async = false): ILinkProvider {
	return {
		provideLinks(_y, callback) {
			const answer = () => callback(texts.length > 0 ? texts.map(link) : undefined);
			if (async) queueMicrotask(answer);
			else answer();
		},
	};
}

function register(...defs: TerminalLinkProviderDef[]): () => void {
	const registry = getTerminalLinksRegistry();
	const disposers = defs.map((def) => registry.register(def));
	return () => disposers.forEach((dispose) => dispose());
}

let handle: TerminalLinksHandle | null = null;
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	resetPluginsForTests();
	getTerminalLinksRegistry();
	errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	handle?.dispose();
	handle = null;
	errorSpy.mockRestore();
});

describe("terminalLinks slot host", () => {
	it("registers ONE provider with ghostty and concatenates links in slot order", async () => {
		register(provider("b", 20, { provider: answering(["b1"], true) }).def, provider("a", 10, { provider: answering(["a1", "a2"]) }).def);
		const { env, registered } = fakeEnv();
		handle = installTerminalLinks(env);
		expect(registered).toHaveLength(1);
		expect(await linksAt(registered[0])).toEqual(["a1", "a2", "b1"]);
	});

	it("isolates a provider that throws: the others still answer", async () => {
		register(
			provider("boom", 10, {
				provider: {
					provideLinks() {
						throw new Error("boom");
					},
				},
				touchAt: () => {
					throw new Error("boom");
				},
				refAt: () => {
					throw new Error("boom");
				},
				underlines: () => {
					throw new Error("boom");
				},
			}).def,
			provider("ok", 20, {
				provider: answering(["ok"]),
				touchAt: () => ({ kind: "web", target: "https://ok", open: () => {} }),
				refAt: () => "dev3://seq/1",
				underlines: () => [{ start: { x: 0, y: 3 }, end: { x: 2, y: 3 } }],
			}).def,
		);
		const { env, registered } = fakeEnv();
		handle = installTerminalLinks(env);
		expect(await linksAt(registered[0])).toEqual(["ok"]);
		expect(handle.touchLinkAt(0, 0)?.target).toBe("https://ok");
		expect(handle.refAt(0, 0)).toBe("dev3://seq/1");
		expect(handle.underlinesForRows([3])).toEqual([{ start: { x: 0, y: 3 }, end: { x: 2, y: 3 } }]);
		expect(errorSpy.mock.calls.map((call: unknown[]) => call[0])).toEqual([
			"[terminalLinks] boom provideLinks failed:",
			"[terminalLinks] boom touchAt failed:",
			"[terminalLinks] boom refAt failed:",
			"[terminalLinks] boom underlines failed:",
		]);
	});

	it("[dispose] drops an unloading plugin's providers from an open terminal and keeps the others answering", async () => {
		register(provider("keeper", 10, { provider: answering(["keeper"]), refAt: () => "dev3://seq/1" }).def);
		const disposeLeaving = vi.fn();
		const leaving = provider("leaving", 5, { provider: answering(["leaving"]), refAt: () => "dev3://seq/2", dispose: disposeLeaving });
		const fiber = getAppRoot().plugin({
			name: "leaving-links",
			inject: ["terminalLinks"],
			apply(ctx: Context) {
				ctx.terminalLinks.register(leaving.def);
			},
		});
		for (let tick = 0; tick < 20; tick++) await Promise.resolve();
		const { env, registered } = fakeEnv();
		handle = installTerminalLinks(env);
		expect(await linksAt(registered[0])).toEqual(["leaving", "keeper"]);
		expect(handle.refAt(0, 0)).toBe("dev3://seq/2");
		await fiber.dispose();
		expect(disposeLeaving).toHaveBeenCalledTimes(1);
		expect(await linksAt(registered[0])).toEqual(["keeper"]);
		expect(handle.refAt(0, 0)).toBe("dev3://seq/1");
		expect(registered).toHaveLength(1);
	});

	it("disposes every instance and stops listening on dispose", () => {
		const dispose = vi.fn();
		const a = provider("a", 10, { dispose });
		register(a.def);
		const { env } = fakeEnv();
		handle = installTerminalLinks(env);
		handle.dispose();
		handle = null;
		expect(dispose).toHaveBeenCalledTimes(1);
		register(provider("late", 20, {}).def);
		expect(a.create).toHaveBeenCalledTimes(1);
	});
});
