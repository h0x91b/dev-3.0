import { act, render, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import type { ExtensionsOverview, InstalledExtension } from "../../../shared/extensions";
import type { ExtensionFailureReport } from "../../../shared/extension-failures";
import { api } from "../../rpc";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../root";
import { SlotErrorBoundary } from "../SlotHost";
import { resolveMenuRow, runMenuItem } from "../menu-rows";
import { SlotItems } from "../SlotItems";
import { SlotRegistry } from "../slot-registry";
import { EXTENSION_FAILURE_HISTORY_LIMIT } from "../../../shared/extension-failures";
import { availableCommands } from "../../commands/available";
import { runCommandSafely, type PaletteCommand } from "../../commands/registry";
import { viewerMatches, type FileViewerItem, type FileViewerMatch } from "../../file-viewers/registry";
import { guardGoToSource, reportGoToSourceFailure, type AnyGoToSource } from "../../go-to-sources/registry";
import { placeOpenInRows } from "../../open-in-targets/rows";
import type { OpenInTarget } from "../../open-in-targets/registry";
import { selectTip } from "../../tips/rotation";
import type { Tip } from "../../tips/registry";
import { panelTitle, type TaskPanelDef } from "../../task-panels/registry";
import { installTerminalLinks } from "../../terminal-links/host";
import type { TerminalLinkEnv } from "../../terminal-links/registry";
import { markDecorationCrashed, placeTerminalTabDecorations, type TerminalTabDecorationItem, type TerminalTabScope } from "../../terminal-tab-decorations/registry";
import { placeTaskMarkers, type TaskMarkerItem, type TaskMarkerScope } from "../../task-markers/registry";
import { getBoardViewRegistry } from "../../board-views/registry";
import { TaskDetailMeta } from "../../task-detail-sections/TaskDetailSections";
import { TASK_DETAIL_META_EXTENSION_BUDGET, type TaskDetailScope, type TaskDetailSectionItem } from "../../task-detail-sections/registry";
import { resetTaskDetailFailuresForTests } from "../../task-detail-sections/TaskDetailSections";
import {
	getPluginsSnapshot,
	reportSlotItemFailure,
	resetPluginsForTests,
	setExtensionImporterForTests,
	setExtensionLoadForTests,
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

describe("load and start failures", () => {
	it("reports a bundle that does not load, with its reason", async () => {
		modules["empty"] = 42;
		await load(extension("empty", ["v"]));
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "empty", kind: "load", message: expect.stringMatching(/default-export/) })]);
	});

	it("reports the original error of an apply() that throws while loading", async () => {
		getAppRoot().provide("board", {} as never);
		modules["thrower"] = viewPlugin("thrower", [], () => {
			throw new Error("apply exploded");
		});
		await load(extension("thrower", ["v"]));
		expect(getPluginsSnapshot().loads["thrower"]).toEqual({ state: "failed", error: "apply exploded" });
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "thrower", kind: "load", message: "apply exploded", stack: expect.stringContaining("apply exploded") })]);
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

	it("tells bun a board-injecting plugin started only once it actually runs", async () => {
		modules["patient"] = viewPlugin("patient", ["patient:v"]);
		await load(extension("patient", ["v"]));
		expect(vi.mocked(api.request.reportExtensionLoaded).mock.calls).toEqual([[{ id: "patient", codeHash: HASH, waiting: true }]]);
		act(() => {
			getAppRoot().provide("board", {} as never);
		});
		await waitFor(() => expect(api.request.reportExtensionLoaded).toHaveBeenLastCalledWith({ id: "patient", codeHash: HASH }));
		expect(api.request.reportExtensionLoaded).toHaveBeenCalledTimes(2);
	});

	// A view on screen renders inside `register()`, before Cordis calls its plugin active: "loaded" sent after the crash wiped it.
	it("reports that a plugin runs before a crash of the view its own registration put on screen", async () => {
		getAppRoot().provide("board", {} as never);
		const order: string[] = [];
		vi.mocked(api.request.reportExtensionLoaded).mockImplementation(async () => void order.push("loaded"));
		vi.mocked(api.request.reportExtensionFailure).mockImplementation(async ({ kind }) => void order.push(kind));
		modules["eager"] = viewPlugin("eager", ["eager:v"]);
		const stop = getBoardViewRegistry().subscribe(() => reportSlotItemFailure("boardViews", "eager:v", "render", "", new Error("first render")));
		await load(extension("eager", ["v"]));
		stop();
		expect(order).toEqual(["loaded", "render"]);
	});

	it("names the version of the code in a report, and the bundle's file instead of its blob URL", async () => {
		modules["named"] = viewPlugin("named", ["named:v"]);
		await load(extension("named", ["v"]));
		const error = new Error("boom");
		error.stack = "Error: boom\n    at View (blob:http://127.0.0.1:5000/3f2b8c1e-aaaa-4bbb-8ccc-1234567890ab:12:7)";
		reportSlotItemFailure("boardViews", "named:v", "render", "", error);
		expect(reports()).toEqual([expect.objectContaining({ codeHash: HASH, stack: expect.stringContaining("at View (index.js:12:7)") })]);
	});

	it("reports an item drawn once, and never one that crashed on its way in", async () => {
		modules["drawn"] = viewPlugin("drawn", ["drawn:v", "drawn:w"]);
		await load(extension("drawn", ["v", "w"]));
		const Crash = () => {
			throw new Error("no");
		};
		const view = render(<SlotErrorBoundary slot="boardViews" resetKey="drawn:v" fallback={() => null}>ok</SlotErrorBoundary>);
		view.rerender(<SlotErrorBoundary slot="boardViews" resetKey="drawn:v" fallback={() => null}>again</SlotErrorBoundary>);
		render(<SlotErrorBoundary slot="boardViews" resetKey="drawn:w" fallback={() => null}><Crash /></SlotErrorBoundary>);
		render(<SlotErrorBoundary slot="boardViews" resetKey="builtin:kanban" fallback={() => null}>ok</SlotErrorBoundary>);
		expect(vi.mocked(api.request.reportExtensionRendered).mock.calls).toEqual([[{ id: "drawn", codeHash: HASH, itemId: "drawn:v" }]]);
	});

	// Review of pr:2546: a diagnostic logged while starting once unloaded a healthy extension.
	it("leaves an extension running when its apply() only logs an error through ctx.logger", async () => {
		modules["chatty"] = {
			name: "chatty",
			inject: ["board", "boardViews"],
			apply(ctx: Context) {
				ctx.logger.error("just a diagnostic line, not a failure");
				ctx.boardViews.register({ id: "chatty:v", label: "v", component: () => null, supportsNarrow: true });
			},
		};
		await load(extension("chatty", ["v"]));
		act(() => {
			getAppRoot().provide("board", {} as never);
		});
		await waitFor(() => expect(getBoardViewRegistry().get("chatty:v")).toBeDefined());
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(getPluginsSnapshot().loads["chatty"]).toEqual({ state: "loaded" });
		expect(reports()).toEqual([]);
	});

	it("keeps the thrown error and its cause, not only what Cordis logs", async () => {
		modules["caused"] = viewPlugin("caused", [], () => {
			throw new Error("outer", { cause: { code: 7 } });
		});
		await load(extension("caused", ["v"]));
		act(() => {
			getAppRoot().provide("board", {} as never);
		});
		await waitFor(() => expect(reports()).toEqual([expect.objectContaining({ kind: "apply", message: 'outer (cause: {"code":7})' })]));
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

describe("guard refusals", () => {
	beforeEach(() => {
		getAppRoot().provide("board", {} as never);
		getAppRoot().plugin(viewPlugin("builtin:kanban", ["builtin:kanban"]));
	});

	it("reports an undeclared item with its slot and id", async () => {
		modules["sneaky"] = viewPlugin("sneaky", ["sneaky:declared", "sneaky:extra"]);
		await load(extension("sneaky", ["declared"]));
		await waitFor(() => expect(getPluginsSnapshot().loads["sneaky"]?.state).toBe("failed"));
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "sneaky", kind: "guard", slot: "boardViews", itemId: "sneaky:extra", message: expect.stringContaining("undeclared") })]);
	});

	it("reports an id another plugin already owns, once", async () => {
		modules["hijack"] = viewPlugin("hijack", ["builtin:kanban"]);
		await load(extension("hijack", ["kanban"]));
		await waitFor(() => expect(getPluginsSnapshot().loads["hijack"]?.state).toBe("failed"));
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "hijack", kind: "guard", slot: "boardViews", itemId: "builtin:kanban", message: expect.stringContaining("already owns") })]);
	});

	it("reports a metadata row over its slot's budget", () => {
		setExtensionLoadForTests("rows", { state: "loaded" });
		const entries = Array.from({ length: TASK_DETAIL_META_EXTENSION_BUDGET + 1 }, (_, i) => ({
			ctx: getAppRoot(),
			def: { id: `rows:r${i}`, region: "meta", label: () => `Row ${i}`, value: () => null } as TaskDetailSectionItem,
		}));
		render(<I18nProvider><TaskDetailMeta scope={{} as TaskDetailScope} entries={entries} /></I18nProvider>);
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "rows", kind: "guard", slot: "taskDetailSections", itemId: `rows:r${TASK_DETAIL_META_EXTENSION_BUDGET}`, message: expect.stringContaining("budget") })]);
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

	it("never reports a built-in's crash, or an id no extension owns", () => {
		render(<SlotErrorBoundary slot="boardViews" resetKey="builtin:table" fallback={() => null}><Crash /></SlotErrorBoundary>);
		render(<SlotErrorBoundary slot="boardViews" resetKey="stranger:view" fallback={() => null}><Crash /></SlotErrorBoundary>);
		expect(reports()).toEqual([]);
	});

	it("reports a callback that throws", () => {
		setExtensionLoadForTests("menus", { state: "loaded" });
		const row = resolveMenuRow("taskMenu", { id: "menus:x", region: "extensions", label: () => { throw new Error("no label"); } }, {});
		expect(row).toBeNull();
		expect(reports()).toEqual([expect.objectContaining({ extensionId: "menus", kind: "callback", slot: "taskMenu", itemId: "menus:x", message: "failed to resolve: no label" })]);
	});

	it("a reload sends the same failure again", async () => {
		getAppRoot().provide("board", {} as never);
		modules["focus-list"] = viewPlugin("focus-list", ["focus-list:focus"]);
		await load(extension("focus-list", ["focus"]));
		await waitFor(() => expect(getBoardViewRegistry().get("focus-list:focus")).toBeDefined());
		const crash = () => render(<SlotErrorBoundary slot="boardViews" resetKey="focus-list:focus" fallback={() => null}><Crash /></SlotErrorBoundary>);
		crash();
		await load(); // unloaded
		await load(extension("focus-list", ["focus"]));
		crash();
		expect(reports().filter((report) => report.kind === "render")).toHaveLength(2);
	});
});

it("merges the record bun pushes, and drops it when bun sends null", () => {
	const record = { extensionId: "focus-list", current: null, history: [] };
	const push = (detail: unknown) => act(() => {
		window.dispatchEvent(new CustomEvent("rpc:extensionFailuresChanged", { detail }));
	});
	push({ extensionId: "other", record: { ...record, extensionId: "other" } });
	push({ extensionId: "focus-list", record });
	expect(Object.keys(getPluginsSnapshot().failures).sort()).toEqual(["focus-list", "other"]);
	push({ extensionId: "focus-list", record: null });
	expect(Object.keys(getPluginsSnapshot().failures)).toEqual(["other"]);
});

describe("volume", () => {
	const failing = { id: "menus:x", region: "extensions", label: () => { throw new Error("no label"); } };

	it("prints one console line and sends one report for a failure that repeats on every render", () => {
		setExtensionLoadForTests("menus", { state: "loaded" });
		for (let i = 0; i < 50; i++) resolveMenuRow("taskMenu", failing, {});
		const lines = vi.mocked(console.error).mock.calls.filter((call) => String(call[0]).startsWith("[extensions]"));
		expect(lines).toHaveLength(1);
		expect(reports()).toHaveLength(1);
	});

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

/**
 * Every slot host's failure path reports into the channel. A host whose report is removed fails its row:
 * opening a slot to extensions relies on all of them.
 */
describe("every slot host reports an extension item's failure", () => {
	const boom = () => {
		throw new Error("boom");
	};
	const ID = "probe:item";
	const cases: { slot: string; kind: string; run: () => void | Promise<void> }[] = [
		{
			slot: "probeSlot", kind: "callback",
			run: () => {
				const registry = new SlotRegistry<{ id: string; component: () => null; when: () => boolean }>(getAppRoot(), "probeSlot", { kind: "contribute", noun: "probe" });
				getAppRoot().plugin({ name: "probe-host", apply: () => { registry.register({ id: ID, component: () => null, when: boom }); } });
				render(<SlotItems registry={registry as never} scope={{}} />);
			},
		},
		{ slot: "taskMenu", kind: "callback", run: async () => { runMenuItem("taskMenu", ID, boom, {}); await Promise.resolve(); } },
		{ slot: "commands", kind: "callback", run: () => { availableCommands([{ origin: "extension", id: ID, order: 0, title: "Probe", scope: "always", when: boom, run: () => {} } as PaletteCommand], {} as never); } },
		{ slot: "commands", kind: "callback", run: async () => { runCommandSafely({ origin: "extension", id: ID, run: boom } as unknown as PaletteCommand, { state: { route: { screen: "dashboard" } } } as never, "en"); await Promise.resolve(); } },
		{ slot: "fileViewers", kind: "callback", run: () => { viewerMatches({ id: ID, matches: boom } as unknown as FileViewerItem, {} as FileViewerMatch); } },
		{ slot: "goToSources", kind: "callback", run: () => { guardGoToSource({ id: ID } as AnyGoToSource, "rows", boom, []); } },
		{ slot: "goToSources", kind: "callback", run: () => { reportGoToSourceFailure({ id: ID } as AnyGoToSource, "select", new Error("boom")); } },
		{ slot: "openInTargets", kind: "callback", run: () => { placeOpenInRows([], [{ ctx: getAppRoot(), def: { id: ID, appId: 42 } as unknown as OpenInTarget }]); } },
		{ slot: "tips", kind: "callback", run: () => { selectTip([{ id: ID, titleKey: "a", bodyKey: "b", icon: "x", score: 3, contexts: ["board"], when: boom } as unknown as Tip], { seen: {}, snoozedUntil: 0 } as never); } },
		{ slot: "taskPanels", kind: "callback", run: () => { panelTitle({ id: ID, title: boom } as unknown as TaskPanelDef, ((key: string) => key) as never); } },
		{ slot: "taskMarkers", kind: "callback", run: () => { placeTaskMarkers([{ ctx: getAppRoot(), def: { id: ID, when: boom } as unknown as TaskMarkerItem }], { surface: "card" } as TaskMarkerScope); } },
		{ slot: "terminalTabDecorations", kind: "callback", run: () => { placeTerminalTabDecorations([{ ctx: getAppRoot(), def: { id: ID, when: boom } as unknown as TerminalTabDecorationItem }], ((key: string) => key) as never, {} as TerminalTabScope); } },
		{ slot: "terminalTabDecorations", kind: "render", run: () => { markDecorationCrashed({ id: ID } as TerminalTabDecorationItem, new Error("boom")); } },
		{
			slot: "terminalLinks", kind: "callback",
			run: async () => {
				await getAppRoot().plugin({ name: "probe-links", inject: ["terminalLinks"], apply: (ctx: Context) => { ctx.terminalLinks.register({ id: ID, order: 0, create: boom } as never); } });
				const term = { registerLinkProvider: () => {}, buffer: { active: { getLine: () => undefined, length: 0 } }, rows: 24 };
				installTerminalLinks({ term, container: document.createElement("div"), taskId: "t", projectId: "p", t: () => ((key: string) => key), osc8UriFor: () => undefined, requestUnderlineRedraw: () => {} } as unknown as TerminalLinkEnv).dispose?.();
			},
		},
	];

	it.each(cases.map((c, index) => [`${c.slot} #${index}`, c] as const))("%s", async (_name, { slot, kind, run }) => {
		setExtensionLoadForTests("probe", { state: "loaded" });
		await run();
		expect(reports()).toContainEqual(expect.objectContaining({ extensionId: "probe", slot, kind, itemId: ID }));
	});
});
