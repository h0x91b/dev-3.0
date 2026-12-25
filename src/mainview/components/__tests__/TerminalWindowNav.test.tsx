import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import TerminalWindowNav from "../TerminalWindowNav";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { notifyTmuxWindowsChanged } from "../../terminal-window-nav";
import type { TmuxWindowEntry } from "../../../shared/types";
import type { Context, Fiber } from "cordis";
import { getAppRoot } from "../../plugins/root";
import { applyBuiltinPlugins, resetPluginsForTests } from "../../plugins/runtime";
import { BUILTIN_TERMINAL_TAB_DECORATIONS_PLUGIN } from "../../terminal-tab-decorations/builtins";
import { BUILTIN_TERMINAL_WINDOW_MENU_PLUGIN } from "../../terminal-window-menu/builtins";
import { getTerminalWindowMenuRegistry, type TerminalWindowMenuItem } from "../../terminal-window-menu/registry";
import { getTerminalTabDecorationRegistry, resetDecorationFailuresForTests, type TerminalTabDecorationItem } from "../../terminal-tab-decorations/registry";

vi.mock("../../rpc", () => ({
	api: { request: { tmuxWindowNavigate: vi.fn(), tmuxCloseWindow: vi.fn(), tmuxNewWindow: vi.fn(), tmuxRenameWindow: vi.fn() } },
}));
vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
import { confirm } from "../../confirm";

function win(index: number, label: string, extra: Partial<TmuxWindowEntry> = {}): TmuxWindowEntry {
	return { windowId: `@${index}`, index, label, active: false, home: false, paneIds: [], panes: 1, sideBySide: false, activity: 100, bell: false, ...extra };
}

const mounts = { count: 0 };
function Terminal() {
	useEffect(() => {
		mounts.count++;
	}, []);
	return <div data-testid="terminal">term</div>;
}

function renderNav(taskTitle?: string, state: { agentWorking?: boolean; agentWaiting?: boolean } = {}) {
	return render(
		<I18nProvider>
			<TerminalWindowNav taskId="task-1" agentWorking={state.agentWorking} agentWaiting={state.agentWaiting} taskTitle={taskTitle}>
				<Terminal />
			</TerminalWindowNav>
		</I18nProvider>,
	);
}

const navigate = () => vi.mocked(api.request.tmuxWindowNavigate);
const respond = (windows: TmuxWindowEntry[]) => navigate().mockResolvedValue({ windows });
const reread = async () => {
	await act(async () => {
		notifyTmuxWindowsChanged("task-1");
	});
};

describe("TerminalWindowNav", () => {
	beforeEach(() => {
		resetPluginsForTests();
		applyBuiltinPlugins([], [BUILTIN_TERMINAL_TAB_DECORATIONS_PLUGIN, BUILTIN_TERMINAL_WINDOW_MENU_PLUGIN]);
		navigate().mockReset();
		vi.mocked(api.request.tmuxCloseWindow).mockReset().mockResolvedValue({ closed: true });
		vi.mocked(confirm).mockReset();
		vi.mocked(api.request.tmuxNewWindow).mockReset().mockResolvedValue(undefined as never);
		vi.mocked(api.request.tmuxRenameWindow).mockReset().mockResolvedValue({ renamed: true });
		mounts.count = 0;
		localStorage.clear();
	});

	it("clicking a window switches to it by id", async () => {
		respond([win(1, "Fix auth", { home: true }), win(2, "zsh", { active: true })]);
		renderNav();
		await userEvent.click(await screen.findByRole("tab", { name: /Fix auth/ }));
		expect(navigate()).toHaveBeenCalledWith({ taskId: "task-1", windowId: "@1" });
	});

	it("the × on a tab closes exactly that window through the shared close path", async () => {
		respond([win(1, "Fix auth", { home: true, active: true }), win(2, "zsh"), win(3, "logs")]);
		renderNav();
		await userEvent.click(await screen.findByRole("button", { name: "Close logs" }));
		expect(api.request.tmuxCloseWindow).toHaveBeenCalledWith({ taskId: "task-1", windowId: "@3" });
	});

	it("closing the agent's window asks first, then retries that same window with force", async () => {
		vi.mocked(api.request.tmuxCloseWindow).mockResolvedValueOnce({ closed: false, reason: "agentWindow", windowId: "@1" });
		vi.mocked(confirm).mockResolvedValue(true);
		respond([win(1, "Fix auth", { home: true, active: true }), win(2, "zsh")]);
		renderNav();
		await userEvent.click(await screen.findByRole("button", { name: "Close Fix auth" }));
		await waitFor(() => expect(api.request.tmuxCloseWindow).toHaveBeenLastCalledWith({ taskId: "task-1", windowId: "@1", force: true }));
		expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true }));
	});

	it("declining the confirmation leaves the agent's window alone", async () => {
		vi.mocked(api.request.tmuxCloseWindow).mockResolvedValueOnce({ closed: false, reason: "agentWindow", windowId: "@1" });
		vi.mocked(confirm).mockResolvedValue(false);
		respond([win(1, "Fix auth", { home: true, active: true }), win(2, "zsh")]);
		renderNav();
		await userEvent.click(await screen.findByRole("button", { name: "Close Fix auth" }));
		await waitFor(() => expect(confirm).toHaveBeenCalled());
		expect(api.request.tmuxCloseWindow).toHaveBeenCalledTimes(1);
	});

	it("double-clicking a tab renames it in place; Enter keeps the new name", async () => {
		respond([win(1, "Fix auth", { home: true, active: true }), win(2, "vite")]);
		renderNav();
		await userEvent.dblClick(await screen.findByRole("tab", { name: "vite" }));
		const field = screen.getByRole("textbox", { name: /Window name/ });
		expect(field).toHaveFocus();
		expect(field).toHaveValue("vite");
		expect(field).toHaveAttribute("placeholder", "vite");
		await userEvent.clear(field);
		await userEvent.type(field, "Dev server{Enter}");
		expect(api.request.tmuxRenameWindow).toHaveBeenCalledWith({ taskId: "task-1", windowId: "@2", name: "Dev server" });
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	it("the + after the last tab opens a new window, even with one window", async () => {
		respond([win(1, "Fix auth", { home: true, active: true })]);
		renderNav();
		const plus = await screen.findByRole("button", { name: "New window" });
		expect(screen.getByRole("tablist")).not.toContainElement(plus);
		await userEvent.click(plus);
		expect(api.request.tmuxNewWindow).toHaveBeenCalledWith({ taskId: "task-1" });
		await waitFor(() => expect(navigate().mock.calls.length).toBeGreaterThan(1));
	});

	describe("terminalWindowMenu slot", () => {
		const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
		async function contribute(items: TerminalWindowMenuItem[]): Promise<Fiber> {
			const fiber = getAppRoot().plugin({
				name: "acme",
				inject: ["terminalWindowMenu"],
				apply(ctx: Context) {
					for (const item of items) ctx.terminalWindowMenu.register(item);
				},
			});
			await settle();
			return fiber;
		}
		/** Menu rows and `---` rules, in document order. */
		const layout = () => [...screen.getByRole("menu").querySelectorAll('[role="menuitem"], .border-t')].map((el) => (el.getAttribute("role") ? el.textContent : "---"));

		it("[dispose] drops a plugin's rows from the open menu when the plugin unloads, keeping the window's own", async () => {
			const fiber = await contribute([{ id: "acme:x", region: "window", label: () => "Acme row", run: () => {} }]);
			respond([win(1, "Fix auth", { home: true, active: true }), win(2, "zsh")]);
			renderNav();
			await userEvent.pointer({ keys: "[MouseRight]", target: await screen.findByRole("tab", { name: "zsh" }) });
			expect(layout().slice(-2)).toEqual(["---", "Acme row"]);
			await act(async () => {
				await fiber.dispose();
			});
			expect(getTerminalWindowMenuRegistry().get("acme:x")).toBeUndefined();
			// The trailing group goes with its last row: no dangling rule.
			expect(layout()).toEqual(["Switch to this window", "Rename", "Close window"]);
			expect(screen.getByTestId("terminal")).toBeInTheDocument();
		});
	});

	describe("terminalTabDecorations slot", () => {
		const glyph = (id: string) => () => <span aria-hidden="true" data-testid={id} />;
		const decoration = (id: string, extra: Partial<TerminalTabDecorationItem> = {}): TerminalTabDecorationItem => ({
			id,
			when: () => true,
			label: () => id,
			component: glyph(id),
			...extra,
		});
		let errorSpy: ReturnType<typeof vi.spyOn>;
		beforeEach(() => {
			resetDecorationFailuresForTests();
			errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
		});
		afterEach(() => errorSpy.mockRestore());

		it("hides a decoration whose when, label or component throws, logs each once, and keeps the row and the built-in", async () => {
			const boom = () => {
				throw new Error("boom");
			};
			getTerminalTabDecorationRegistry().register(decoration("ext:when", { when: boom }));
			getTerminalTabDecorationRegistry().register(decoration("ext:label", { label: boom }));
			getTerminalTabDecorationRegistry().register(decoration("ext:render", { component: boom }));
			respond([win(1, "Fix auth", { home: true, active: true }), win(2, "tests", { bell: true }), win(3, "logs", { bell: true })]);
			const { container } = renderNav();
			await screen.findByRole("tab", { name: /^tests, bell/ });
			await reread();
			await reread();
			expect(screen.getByRole("tab", { name: "tests, bell" })).toBeInTheDocument();
			expect(container.querySelectorAll('[data-window-marker="bell"]')).toHaveLength(2);
			expect(screen.getByTestId("terminal")).toBeInTheDocument();
			const reports = errorSpy.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.includes("terminal tab decoration"));
			expect(reports).toEqual([
				"[slots] when of terminal tab decoration ext:when threw; hiding it:",
				"[slots] label of terminal tab decoration ext:label threw; hiding it:",
				"[slots] render of terminal tab decoration ext:render threw; hiding it:",
			]);
		});
	});
});
