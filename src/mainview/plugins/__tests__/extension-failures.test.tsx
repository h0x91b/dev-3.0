import { act, render, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import type { ExtensionsOverview, InstalledExtension } from "../../../shared/extensions";
import type { ExtensionFailureReport } from "../../../shared/extension-failures";
import { api } from "../../rpc";
import { getAppRoot } from "../root";
import { SlotErrorBoundary } from "../SlotHost";
import { resolveMenuRow } from "../menu-rows";
// Defines the boardViews slot the test plugins inject.
import "../../board-views/registry";
import { EXTENSION_FAILURE_HISTORY_LIMIT } from "../../../shared/extension-failures";
import { resetTaskDetailFailuresForTests } from "../../task-detail-sections/TaskDetailSections";
import {
	getPluginsSnapshot,
	reportSlotItemFailure,
	resetPluginsForTests,
	setExtensionImporterForTests,
	setExtensionLoadForTests,
	setLoadTimeoutForTests,
	clearExtensionFailure,
	startPlugins,
	syncPlugins,
} from "../runtime";

/**
 * The failure channel (`decisions/2026/12/09/extension-failure-channel.md`): every kind of extension
 * failure reaches bun through `reportExtensionFailure`. Each test here fails if its report is removed.
 */

vi.mock("../../rpc", () => ({
	api: {
		request: {
			listExtensions: vi.fn(),
			getExtensionSource: vi.fn(),
			setExtensionsEnabled: vi.fn(),
			getExtensionFailures: vi.fn(async () => ({})),
			reportExtensionFailure: vi.fn(async () => {}),
			reportExtensionLoaded: vi.fn(async () => {}),
			reportExtensionRendered: vi.fn(async () => {}),
		},
	},
}));

const HASH = "a".repeat(64);

function extension(id: string, views: string[]): InstalledExtension {
	return {
		id,
		codeHash: HASH,
		status: "active",
		manifest: { id, name: id, version: "1.0.0", publisher: "P", engines: { dev3: "^1.0.0" }, main: "index.js", contributes: { boardViews: views.map((view) => ({ id: view, label: view })) } },
	};
}

function overview(extensions: InstalledExtension[]): ExtensionsOverview {
	return { enabled: true, enabledSetting: true, lockedBy: null, apiVersion: "1.0.0", disabledBuiltins: [], extensions };
}

function viewPlugin(name: string, ids: string[], apply?: () => void) {
	return {
		name,
		inject: ["board", "boardViews"],
		apply(ctx: Context) {
			apply?.();
			for (const id of ids) ctx.boardViews.register({ id, label: id, component: () => null, supportsNarrow: true });
		},
	};
}

let modules: Record<string, unknown> = {};

function reports(): ExtensionFailureReport[] {
	return vi.mocked(api.request.reportExtensionFailure).mock.calls.map(([report]) => report);
}

beforeEach(() => {
	resetPluginsForTests();
	resetTaskDetailFailuresForTests();
	modules = {};
	vi.mocked(api.request.reportExtensionFailure).mockClear();
	vi.mocked(api.request.reportExtensionLoaded).mockClear();
	vi.mocked(api.request.reportExtensionRendered).mockClear();
	let next = 0;
	const byUrl = new Map<string, string>();
	vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:test/${next++}`);
	vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
	vi.mocked(api.request.getExtensionSource).mockImplementation(async ({ id }) => {
		byUrl.set(`blob:test/${next}`, id);
		return id;
	});
	setExtensionImporterForTests(async (url) => ({ default: modules[byUrl.get(url)!] }));
	vi.spyOn(console, "error").mockImplementation(() => {});
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.mocked(api.request.listExtensions).mockResolvedValue(overview([]));
	startPlugins([]);
});

afterEach(() => vi.restoreAllMocks());

async function load(...extensions: InstalledExtension[]): Promise<void> {
	vi.mocked(api.request.listExtensions).mockResolvedValue(overview(extensions));
	await syncPlugins();
}

describe("the tripwire", () => {
	const NOTE = "dev3-extension-running:";
	const left = () => Object.keys(localStorage).filter((key) => key.startsWith(NOTE));

	it("leaves off the extension that froze a window, and only that one, until it is retried or its code changes", async () => {
		localStorage.setItem(`${NOTE}frozen`, JSON.stringify({ id: "loop", codeHash: HASH, doing: "loop:v", at: Date.now() - 60_000 }));
		localStorage.setItem(`${NOTE}busy`, JSON.stringify({ id: "fine", codeHash: HASH, doing: "loading", at: Date.now() }));
		modules = { loop: viewPlugin("loop", []), fine: viewPlugin("fine", []) };
		await load(extension("loop", ["v"]), extension("fine", ["v"]));
		expect(getPluginsSnapshot().loads).toMatchObject({ loop: { state: "failed" }, fine: { state: "loaded" } });
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "loop", message: expect.stringContaining("loop:v") })]);
		clearExtensionFailure("loop");
		await syncPlugins();
		expect(getPluginsSnapshot().loads.loop).toEqual({ state: "loaded" });
		localStorage.clear();
	});

	it("has the note in storage while the code runs, and wipes it after", async () => {
		const seen: string[] = [];
		const look = (what: string) => left().length === 1 && seen.push(what);
		modules["noted"] = { name: "noted", apply: () => void look("apply") };
		await load(extension("noted", ["v"]));
		function Item() {
			look("render");
			return null;
		}
		render(<SlotErrorBoundary slot="boardViews" resetKey="noted:v" fallback={() => null}><Item /></SlotErrorBoundary>);
		expect(new Set(seen)).toEqual(new Set(["apply", "render"]));
		expect(left()).toEqual([]);
	});

	it("gives up an extension that never finishes loading, and loads the next one", async () => {
		setLoadTimeoutForTests(20);
		modules = { stuck: { name: "stuck", apply: () => new Promise(() => {}) }, next: viewPlugin("next", []) };
		await load(extension("stuck", ["v"]), extension("next", ["v"]));
		expect(getPluginsSnapshot().loads).toMatchObject({ stuck: { state: "failed" }, next: { state: "loaded" } });
	});
});

describe("load and start failures", () => {
	it("reports a bundle that does not load, with its reason", async () => {
		modules["empty"] = 42;
		await load(extension("empty", ["v"]));
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "empty", kind: "load", message: expect.stringMatching(/default-export/) })]);
	});

	it("reports an apply() that throws after load, once a board opens, and marks the extension failed", async () => {
		modules["late"] = viewPlugin("late", ["late:v"], () => {
			throw new Error("board was not what I expected");
		});
		await load(extension("late", ["v"]));
		expect(getPluginsSnapshot().loads["late"]).toEqual({ state: "loaded" });
		// Its plugin has not run yet, so bun's failure from an earlier start must stand.
		expect(vi.mocked(api.request.reportExtensionLoaded).mock.calls).toEqual([[{ id: "late", codeHash: HASH, waiting: true }]]);
		expect(reports()).toEqual([]);

		act(() => {
			getAppRoot().provide("board", {} as never);
		});
		await waitFor(() => expect(reports()).toEqual([expect.objectContaining({ extensionId: "late", kind: "apply", message: "board was not what I expected" })]));
		expect(getPluginsSnapshot().loads["late"]).toEqual({ state: "failed", error: "board was not what I expected" });
		expect(vi.mocked(console.error).mock.calls.some((call) => String(call[0]).includes("[extensions] late failed to start"))).toBe(true);
	});

	it("names the version of the code in a report, and the bundle's file instead of its blob URL", async () => {
		modules["named"] = viewPlugin("named", ["named:v"]);
		await load(extension("named", ["v"]));
		const error = new Error("boom");
		error.stack = "Error: boom\n    at View (blob:http://127.0.0.1:5000/3f2b8c1e-aaaa-4bbb-8ccc-1234567890ab:12:7)";
		reportSlotItemFailure("boardViews", "named:v", "render", "", error);
		expect(reports()).toEqual([expect.objectContaining({ codeHash: HASH, stack: expect.stringContaining("at View (index.js:12:7)") })]);
	});

	it("keeps a built-in's plugin errors out of the channel", async () => {
		getAppRoot().plugin({ name: "builtin:probe", inject: ["board"], apply() { throw new Error("built-in broke"); } });
		act(() => {
			getAppRoot().provide("board", {} as never);
		});
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(reports()).toEqual([]);
	});
});

describe("item failures", () => {
	function Crash(): never {
		throw new Error("render exploded");
	}

	it("reports an extension item's render crash with the slot and item id, once per load", () => {
		setExtensionLoadForTests("focus-list", { state: "loaded" });
		for (let i = 0; i < 2; i++) {
			render(<SlotErrorBoundary slot="boardViews" resetKey="focus-list:focus" fallback={() => null}><Crash /></SlotErrorBoundary>);
		}
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "focus-list", kind: "render", slot: "boardViews", itemId: "focus-list:focus", message: "render exploded", stack: expect.stringContaining("render exploded") })]);
	});
});

describe("volume", () => {
	const failing = { id: "menus:x", region: "extensions", label: () => { throw new Error("no label"); } };

	it("caps distinct reports per load with one marker, but never drops a failure that unloads it", async () => {
		let broken = false;
		modules["noisy"] = viewPlugin("noisy", ["noisy:v"], () => {
			if (broken) throw new Error("finally broke");
		});
		await load(extension("noisy", ["v"]));
		for (let i = 0; i < 50; i++) {
			resolveMenuRow("taskMenu", { ...failing, id: "noisy:x", label: () => { throw new Error(`no label for task ${i}`); } }, {});
		}
		expect(reports()).toHaveLength(EXTENSION_FAILURE_HISTORY_LIMIT + 1);
		expect(reports()[reports().length - 1]?.message).toMatch(/not reported until the extension loads again/);

		vi.mocked(api.request.reportExtensionFailure).mockClear();
		broken = true;
		act(() => {
			getAppRoot().provide("board", {} as never);
		});
		await waitFor(() => expect(reports()).toEqual([expect.objectContaining({ extensionId: "noisy", kind: "apply" })]));
	});
});

