import { act, render, waitFor } from "@testing-library/react";
import type { Context } from "cordis";
import type { ExtensionsOverview, InstalledExtension } from "../../../shared/extensions";
import type { ExtensionFailureReport } from "../../../shared/extension-failures";
import { api } from "../../rpc";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../root";
import { SlotErrorBoundary } from "../SlotHost";
import { resolveMenuRow } from "../menu-rows";
import { getBoardViewRegistry } from "../../board-views/registry";
import { TaskDetailMeta } from "../../task-detail-sections/TaskDetailSections";
import { TASK_DETAIL_META_EXTENSION_BUDGET, type TaskDetailScope, type TaskDetailSectionItem } from "../../task-detail-sections/registry";
import { resetTaskDetailFailuresForTests } from "../../task-detail-sections/TaskDetailSections";
import {
	getPluginsSnapshot,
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
		},
	},
}));

function extension(id: string, views: string[]): InstalledExtension {
	return {
		id,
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
		expect(api.request.reportExtensionLoaded).toHaveBeenCalledWith({ id: "late" });
		expect(reports()).toEqual([]);

		act(() => {
			getAppRoot().provide("board", {} as never);
		});
		await waitFor(() => expect(reports()).toEqual([expect.objectContaining({ extensionId: "late", kind: "apply", message: "board was not what I expected" })]));
		expect(getPluginsSnapshot().loads["late"]).toEqual({ state: "failed", error: "board was not what I expected" });
		expect(vi.mocked(console.error).mock.calls.some((call) => String(call[0]).includes("[extensions] late failed to start"))).toBe(true);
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

it("takes bun's pushed failure state into the snapshot", () => {
	const failures = { "focus-list": { extensionId: "focus-list", current: null, history: [] } };
	act(() => {
		window.dispatchEvent(new CustomEvent("rpc:extensionFailuresChanged", { detail: { failures } }));
	});
	expect(getPluginsSnapshot().failures).toEqual(failures);
});
