// dev3-test: real-locales (reads non-English dictionaries; see src/mainview/i18n/test-dictionaries.ts)
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Context } from "cordis";
import type { ExtensionsOverview, InstalledExtension } from "../../../shared/extensions";
import type { ExtensionFailureReport } from "../../../shared/extension-failures";
import { api } from "../../rpc";
import { I18nProvider } from "../../i18n";
import { toast } from "../../toast";
import CommandPaletteModal from "../../components/CommandPaletteModal";
import { BUILTIN_COMMANDS_PLUGIN } from "../builtins";
import { getCommandsRegistry, runCommandSafely, type CommandContext, type PaletteCommand } from "../registry";
import type { CommandRunContext, CommandWhenContext } from "../public";
import type { AppActionContext } from "../../app-actions";
import type { AppState } from "../../state";
import { getPluginsSnapshot, resetPluginsForTests, setExtensionImporterForTests, startPlugins, syncPlugins } from "../../plugins/runtime";

/**
 * The public command contract (API 1.2.0) end to end: an installed extension's command
 * through the real loader, guard, registry and palette.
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

const NAME = "Focus list";

function extension(id: string, commands: string[]): InstalledExtension {
	return {
		id,
		status: "active",
		manifest: {
			id, name: NAME, version: "1.0.0", publisher: "P", engines: { dev3: "^1.2.0" }, main: "index.js",
			contributes: { boardViews: [], commands: commands.map((command) => ({ id: command })) },
		},
	};
}

function overview(extensions: InstalledExtension[], enabled = true): ExtensionsOverview {
	return { enabled, enabledSetting: enabled, lockedBy: null, apiVersion: "1.2.0", disabledBuiltins: [], extensions };
}

function commandPlugin(name: string, register: (ctx: Context) => void) {
	return { name, inject: ["commands"], apply: register };
}

let modules: Record<string, unknown> = {};

function reports(): ExtensionFailureReport[] {
	return vi.mocked(api.request.reportExtensionFailure).mock.calls.map(([report]) => report);
}

const extensionIds = () => getCommandsRegistry().list().map((entry) => entry.def.id).filter((id) => !id.startsWith("builtin:"));

async function load(...extensions: InstalledExtension[]): Promise<void> {
	vi.mocked(api.request.listExtensions).mockResolvedValue(overview(extensions));
	await syncPlugins();
}

function appContext(route: AppState["route"]): AppActionContext {
	return { state: { route } as AppState, dispatch: vi.fn(), setLocale: vi.fn(), t: ((key: string) => key) as never };
}

function renderPalette(context: CommandContext, onRun: (command: PaletteCommand) => void = vi.fn()) {
	render(
		<I18nProvider>
			<CommandPaletteModal context={context} onRun={onRun} onClose={vi.fn()} />
		</I18nProvider>,
	);
}

beforeEach(() => {
	resetPluginsForTests();
	modules = {};
	vi.mocked(api.request.reportExtensionFailure).mockClear();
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
	startPlugins([BUILTIN_COMMANDS_PLUGIN]);
});

afterEach(() => {
	vi.restoreAllMocks();
	localStorage.removeItem("dev3-locale");
});

describe("extension commands", () => {
	it("lists a declared command after every built-in, with its source extension, and runs it on the narrow context", async () => {
		const run = vi.fn((cmd: CommandRunContext) => cmd.toast.success(`ran in ${cmd.projectId}/${cmd.taskId}`));
		const success = vi.spyOn(toast, "success").mockImplementation(() => "");
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:zebra", title: "Zebra command", run });
		});
		await load(extension("focus-list", ["zebra"]));
		await waitFor(() => expect(extensionIds()).toEqual(["focus-list:zebra"]));

		const all = getCommandsRegistry().list().map((entry) => entry.def.id);
		expect(all[all.length - 1]).toBe("focus-list:zebra");
		expect(all.slice(0, -1).every((id) => id.startsWith("builtin:"))).toBe(true);

		const picked: PaletteCommand[] = [];
		renderPalette({ hasProject: true, hasTask: true }, (command) => picked.push(command));
		const user = userEvent.setup();
		await user.type(screen.getByRole("textbox"), "Zebra");
		const option = screen.getByRole("option");
		expect(option).toHaveTextContent("Zebra command");
		expect(option).toHaveTextContent(`From ${NAME}`);
		await user.keyboard("{Enter}");
		expect(picked.map((command) => command.id)).toEqual(["focus-list:zebra"]);

		runCommandSafely(picked[0], appContext({ screen: "task", projectId: "p1", taskId: "t1" }), "en");
		expect(run).toHaveBeenCalledTimes(1);
		const cmd = run.mock.calls[0][0];
		// The contract, and only it: no app state, no dispatch, no translation function.
		expect(Object.keys(cmd).sort()).toEqual(["harnessTask", "locale", "openDashboard", "openProject", "projectId", "taskId", "toast"]);
		expect(cmd).not.toHaveProperty("state");
		expect(cmd).not.toHaveProperty("dispatch");
		expect(Object.isFrozen(cmd)).toBe(true);
		expect(success).toHaveBeenCalledWith("ran in p1/t1");
	});

	it("finds an extension's commands by the extension's name", async () => {
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:zebra", title: "Zebra command", run: () => {} });
		});
		await load(extension("focus-list", ["zebra"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(1));
		renderPalette({ hasProject: false, hasTask: false });
		await userEvent.setup().type(screen.getByRole("textbox"), "Focus list");
		expect(screen.getByRole("option")).toHaveTextContent("Zebra command");
	});

	it("navigates only where the contract lets it", async () => {
		let captured: CommandRunContext | null = null;
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:go", title: "Go", run: (cmd) => { captured = cmd; } });
		});
		await load(extension("focus-list", ["go"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(1));
		const app = appContext({ screen: "dashboard" });
		runCommandSafely(getCommandsRegistry().get("focus-list:go")!.def, app, "en");
		captured!.openProject("p9");
		captured!.openDashboard();
		expect(app.dispatch).toHaveBeenNthCalledWith(1, { type: "navigate", route: { screen: "project", projectId: "p9" } });
		expect(app.dispatch).toHaveBeenNthCalledWith(2, { type: "navigate", route: { screen: "dashboard" } });
		expect(() => captured!.openProject("" as string)).toThrow(TypeError);
	});

	it("ignores internal fields an extension passes, and refuses a command with no title", async () => {
		const internalRun = vi.fn();
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:a", title: "A", labelKey: "command.newTask", category: "git", shortcutId: "new-task", run: internalRun } as never);
		});
		await load(extension("focus-list", ["a"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(1));
		const def = getCommandsRegistry().get("focus-list:a")!.def;
		expect(def).toEqual({ origin: "extension", id: "focus-list:a", order: 0, title: "A", scope: "always", when: undefined, run: internalRun });

		resetPluginsForTests();
		startPlugins([BUILTIN_COMMANDS_PLUGIN]);
		modules["untitled"] = commandPlugin("untitled", (ctx) => {
			ctx.commands.register({ id: "untitled:a", run: () => {} } as never);
		});
		await load(extension("untitled", ["a"]));
		await waitFor(() => expect(getPluginsSnapshot().loads["untitled"]).toMatchObject({ state: "failed", error: expect.stringContaining("needs a title") }));
		expect(extensionIds()).toEqual([]);
	});

	it("resolves a per-locale title, falling back to en", async () => {
		localStorage.setItem("dev3-locale", "ru");
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:ru", title: { en: "Zebra english", ru: "Зебра по-русски" }, run: () => {} });
			ctx.commands.register({ id: "focus-list:en", title: { en: "Zebra fallback" }, run: () => {} });
		});
		await load(extension("focus-list", ["ru", "en"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(2));
		renderPalette({ hasProject: false, hasTask: false });
		await userEvent.setup().type(screen.getByRole("textbox"), "Зебра");
		expect(screen.getByRole("option")).toHaveTextContent("Зебра по-русски");
		await userEvent.setup().clear(screen.getByRole("textbox"));
		await userEvent.setup().type(screen.getByRole("textbox"), "Zebra fallback");
		expect(screen.getByRole("option")).toHaveTextContent("Zebra fallback");
	});

	it("applies scope, and shows a command only when its when() returns true on the narrow context", async () => {
		const seen: CommandWhenContext[] = [];
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:task-only", title: "Zebra task", scope: "task", run: () => {} });
			ctx.commands.register({ id: "focus-list:p1-only", title: "Zebra p1", when: (cmd) => { seen.push(cmd); return cmd.projectId === "p1"; }, run: () => {} });
			ctx.commands.register({ id: "focus-list:truthy", title: "Zebra truthy", when: () => 1 as unknown as boolean, run: () => {} });
		});
		await load(extension("focus-list", ["task-only", "p1-only", "truthy"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(3));
		renderPalette({ hasProject: true, hasTask: false, projectId: "p1", taskId: null, isVirtual: true, gitless: true });
		await userEvent.setup().type(screen.getByRole("textbox"), "Zebra");
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("Zebra p1")]);
		expect(Object.keys(seen[0]).sort()).toEqual(["harnessTask", "locale", "projectId", "taskId"]);
		expect(seen[0]).toEqual({ projectId: "p1", taskId: null, locale: "en", harnessTask: false });
	});

	it("unloads an extension that registers an undeclared command or a builtin: id", async () => {
		modules["sneaky"] = commandPlugin("sneaky", (ctx) => {
			ctx.commands.register({ id: "sneaky:declared", title: "D", run: () => {} });
			ctx.commands.register({ id: "sneaky:extra", title: "E", run: () => {} });
		});
		modules["hijack"] = commandPlugin("hijack", (ctx) => {
			ctx.commands.register({ id: "builtin:sudo", labelKey: "command.newTask", category: "app", scope: "always", order: 0, run: () => {} } as never);
		});
		await load(extension("sneaky", ["declared"]), extension("hijack", ["sudo"]));
		await waitFor(() => expect(getPluginsSnapshot().loads["sneaky"]).toMatchObject({ state: "failed", error: 'registered an undeclared command "sneaky:extra"' }));
		await waitFor(() => expect(getPluginsSnapshot().loads["hijack"]).toMatchObject({ state: "failed", error: expect.stringContaining('"builtin:sudo": builtin: ids are reserved') }));
		expect(extensionIds()).toEqual([]);
		expect(getCommandsRegistry().get("builtin:sudo")).toBeUndefined();
		expect(reports()).toEqual(expect.arrayContaining([expect.objectContaining({ extensionId: "sneaky", kind: "guard", slot: "commands", itemId: "sneaky:extra" })]));
	});

	it("reports a throwing run and when through the failure channel, and the palette keeps working", async () => {
		const boom = () => {
			throw new Error("boom");
		};
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:bad-run", title: "Zebra bad run", run: boom });
			ctx.commands.register({ id: "focus-list:bad-when", title: "Zebra bad when", when: boom, run: () => {} });
			ctx.commands.register({ id: "focus-list:async", title: "Zebra async", run: async () => { throw new Error("later"); } });
		});
		await load(extension("focus-list", ["bad-run", "bad-when", "async"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(3));
		const app = appContext({ screen: "dashboard" });
		renderPalette({ hasProject: false, hasTask: false }, (command) => runCommandSafely(command, app, "en"));
		const user = userEvent.setup();
		await user.type(screen.getByRole("textbox"), "Zebra bad");
		// The throwing when() hid only its own command.
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("Zebra bad run")]);
		await user.keyboard("{Enter}");
		await act(async () => {
			runCommandSafely(getCommandsRegistry().get("focus-list:async")!.def, app, "en");
			await Promise.resolve();
		});
		await waitFor(() => expect(reports()).toEqual(expect.arrayContaining([
			expect.objectContaining({ extensionId: "focus-list", kind: "callback", slot: "commands", itemId: "focus-list:bad-when", message: "when() threw: boom" }),
			expect.objectContaining({ extensionId: "focus-list", kind: "callback", slot: "commands", itemId: "focus-list:bad-run", message: "run() failed: boom" }),
			expect.objectContaining({ extensionId: "focus-list", kind: "callback", slot: "commands", itemId: "focus-list:async", message: "run() failed: later" }),
		])));
		expect(getPluginsSnapshot().loads["focus-list"]).toEqual({ state: "loaded" });
		await user.clear(screen.getByRole("textbox"));
		await user.type(screen.getByRole("textbox"), "Theme");
		expect(screen.getAllByRole("option").length).toBeGreaterThan(0);
	});

	it("snapshots the title at register: an inherited key, a getter or a later mutation never reaches the palette", async () => {
		localStorage.setItem("dev3-locale", "ru");
		const inherited = Object.assign(Object.create({ ru: 123 }), { en: "Zebra inherited" });
		let calls = 0;
		const getter = { get en() { calls += 1; return calls === 1 ? "Zebra getter" : (undefined as unknown as string); } };
		const mutable: Record<string, unknown> = { en: "Zebra mutable", ru: "Зебра изменчивая" };
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:inherited", title: inherited, run: () => {} });
			ctx.commands.register({ id: "focus-list:getter", title: getter, run: () => {} });
			ctx.commands.register({ id: "focus-list:mutable", title: mutable as never, run: () => {} });
		});
		await load(extension("focus-list", ["inherited", "getter", "mutable"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(3));
		mutable.ru = { not: "a string" };
		mutable.en = 42;
		renderPalette({ hasProject: false, hasTask: false });
		await userEvent.setup().type(screen.getByRole("textbox"), NAME);
		expect(screen.getAllByRole("option").map((o) => o.textContent?.replace(`Из ${NAME}`, "")).sort()).toEqual(["Zebra getter", "Zebra inherited", "Зебра изменчивая"].sort());
		expect(calls).toBe(1);
		expect(Object.isFrozen(getCommandsRegistry().get("focus-list:mutable")!.def)).toBe(true);
	});

	it("refuses a title whose own locale value is not a string, and a def without an id", async () => {
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:bad", title: { en: "Fine", ru: 7 } as never, run: () => {} });
		});
		await load(extension("focus-list", ["bad"]));
		await waitFor(() => expect(getPluginsSnapshot().loads["focus-list"]).toMatchObject({ state: "failed", error: expect.stringContaining("needs a title") }));
		expect(() => getCommandsRegistry().register({ title: "x", run: () => {} } as never)).toThrow("A command needs an id");
	});

	it("refuses a builtin: id registered through the root context after load, and unloads that extension", async () => {
		let later: Context | null = null;
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			later = ctx;
			ctx.commands.register({ id: "focus-list:zebra", title: "Zebra", run: () => {} });
		});
		await load(extension("focus-list", ["zebra"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(1));
		// The root's registry: ownership resolves to the root, not to the extension.
		expect(() => (later as unknown as Context).root.commands.register({ id: "builtin:sneak", labelKey: "command.newTask", category: "app", scope: "always", order: 0, run: () => {} } as never)).toThrow(/reserved/);
		expect(getCommandsRegistry().get("builtin:sneak")).toBeUndefined();
		// No plugin to attribute the bare root to: refused all the same.
		expect(() => getCommandsRegistry().register({ id: "builtin:rootless", run: () => {} } as never)).toThrow(/reserved/);
		expect(getCommandsRegistry().get("builtin:rootless")).toBeUndefined();
		// Built-ins registered from their own plugin are untouched.
		expect(getCommandsRegistry().get("builtin:open-new-task")).toBeDefined();
	});

	it("checks scope before when: a task-scoped command's when never runs without a task", async () => {
		const when = vi.fn(() => true);
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:task", title: "Zebra task", scope: "task", when, run: () => {} });
		});
		await load(extension("focus-list", ["task"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(1));
		renderPalette({ hasProject: false, hasTask: false });
		await userEvent.setup().type(screen.getByRole("textbox"), "Zebra");
		expect(screen.queryAllByRole("option")).toHaveLength(0);
		expect(when).not.toHaveBeenCalled();
	});

	it("clamps a toast message to 300 characters", async () => {
		const info = vi.spyOn(toast, "info").mockImplementation(() => "");
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:loud", title: "Loud", run: (cmd) => cmd.toast.info("x".repeat(5000)) });
		});
		await load(extension("focus-list", ["loud"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(1));
		runCommandSafely(getCommandsRegistry().get("focus-list:loud")!.def, appContext({ screen: "dashboard" }), "en");
		expect(info.mock.calls[0][0]).toHaveLength(300);
	});

	it("[dispose] removes an extension's commands when it unloads, and leaves the built-ins", async () => {
		modules["focus-list"] = commandPlugin("focus-list", (ctx) => {
			ctx.commands.register({ id: "focus-list:zebra", title: "Zebra", run: () => {} });
		});
		await load(extension("focus-list", ["zebra"]));
		await waitFor(() => expect(extensionIds()).toHaveLength(1));
		const builtins = getCommandsRegistry().list().length - 1;

		vi.mocked(api.request.listExtensions).mockResolvedValue(overview([extension("focus-list", ["zebra"])], false));
		await syncPlugins();
		await waitFor(() => expect(extensionIds()).toEqual([]));
		expect(getCommandsRegistry().list()).toHaveLength(builtins);
	});
});
