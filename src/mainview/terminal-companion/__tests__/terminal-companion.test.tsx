import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { Context } from "cordis";
import { useEffect } from "react";
import { _resetFileExplorerPrefs, getFileExplorerPrefs, setFileExplorerMode } from "../../file-explorer-prefs";
import { I18nProvider } from "../../i18n";
import { getAppRoot } from "../../plugins/root";
import { applyBuiltinPlugins, resetPluginsForTests } from "../../plugins/runtime";
import { BUILTIN_TERMINAL_COMPANION_PLUGIN, FILE_EXPLORER_COMPANION_ID } from "../builtins";
import { useTerminalCompanionProps } from "../props";
import { TerminalCompanion } from "../TerminalCompanion";

const explorer = vi.hoisted(() => ({ crash: false, mounts: 0 }));
const terminalMounts = vi.hoisted(() => ({ count: 0 }));
const tooltip = vi.hoisted(() => ({ throwsLeft: 0 }));

vi.mock("../../components/Tooltip", () => ({
	default: ({ children }: { children: React.ReactNode }) => {
		if (tooltip.throwsLeft > 0) {
			tooltip.throwsLeft--;
			throw new Error("frame boom");
		}
		return <>{children}</>;
	},
}));

vi.mock("../../rpc", () => ({ api: { request: {} } }));
vi.mock("../../components/FileExplorer", () => ({
	default: ({ taskId }: { taskId?: string | null }) => {
		if (explorer.crash) throw new Error("explorer boom");
		useEffect(() => {
			explorer.mounts++;
		}, []);
		return <div data-testid="explorer">{taskId}</div>;
	},
	ExplorerRailGlyph: () => null,
}));

function Terminal() {
	useEffect(() => {
		terminalMounts.count++;
	}, []);
	return <div data-testid="terminal" />;
}

async function settle(): Promise<void> {
	for (let tick = 0; tick < 50; tick++) await act(async () => {});
}

function Pane({ taskId }: { taskId: string }) {
	return (
		<I18nProvider>
			<TerminalCompanion projectId="p1" taskId={taskId} rootLabel="branch" enabled>
				<Terminal />
			</TerminalCompanion>
		</I18nProvider>
	);
}

beforeEach(() => {
	resetPluginsForTests();
	localStorage.clear();
	_resetFileExplorerPrefs();
	setFileExplorerMode("pinned");
	explorer.crash = false;
	explorer.mounts = 0;
	tooltip.throwsLeft = 0;
	terminalMounts.count = 0;
});

describe("terminal companion slot", () => {
	it("shows a crashed explorer's notice inside its column, leaves the terminal alone and lets it be hidden", async () => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		applyBuiltinPlugins([], [BUILTIN_TERMINAL_COMPANION_PLUGIN]);
		await settle();
		explorer.crash = true;
		const { rerender } = render(<Pane taskId="t1" />);
		const terminal = screen.getByTestId("terminal");
		const notice = within(screen.getByTestId("file-explorer-pinned")).getByTestId("file-explorer-crashed");
		expect(notice.textContent).toContain("The file explorer stopped working.");

		explorer.crash = false;
		rerender(<Pane taskId="t2" />);
		expect(screen.queryByTestId("file-explorer-crashed")).toBeNull();
		expect(screen.getByTestId("explorer").textContent).toBe("t2");

		explorer.crash = true;
		rerender(<Pane taskId="t3" />);
		fireEvent.click(within(screen.getByTestId("file-explorer-crashed")).getByRole("button", { name: "Hide explorer" }));
		expect(getFileExplorerPrefs().mode).toBe("hidden");
		expect(screen.getByTestId("terminal")).toBe(terminal);
		expect(terminalMounts.count).toBe(1);
		errors.mockRestore();
	});

	it("[dispose] goes back to the built-in explorer around the terminal when the plugin holding the companion unloads", async () => {
		function LeavingCompanion() {
			return <div data-testid="leaving-companion">{useTerminalCompanionProps().children}</div>;
		}
		const fiber = getAppRoot().plugin({
			name: "leaving-companion",
			inject: ["terminalCompanion"],
			apply(ctx: Context) {
				ctx.terminalCompanion.register({ id: FILE_EXPLORER_COMPANION_ID, component: LeavingCompanion });
			},
		});
		await settle();
		render(<Pane taskId="t1" />);
		expect(screen.getByTestId("leaving-companion")).toBeTruthy();
		expect(screen.getByTestId("terminal")).toBeTruthy();
		await act(async () => {
			await fiber.dispose();
		});
		expect(screen.queryByTestId("leaving-companion")).toBeNull();
		expect(screen.getByTestId("explorer").textContent).toBe("t1");
		expect(screen.getByTestId("terminal")).toBeTruthy();
		// Any companion swap remounts the terminal once (known limit, an opening-track precondition):
		// decisions/2026/11/21/terminal-companion-slot.md, Risks. Fixing it should make this 1.
		expect(terminalMounts.count).toBe(2);
		expect(screen.queryByRole("alert")).toBeNull();
	});
});
