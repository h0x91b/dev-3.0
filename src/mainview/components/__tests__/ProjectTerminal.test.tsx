import { useEffect } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ProjectTerminal, {} from "../ProjectTerminal";
import { I18nProvider } from "../../i18n";
import { api } from "../../rpc";
import { confirm } from "../../confirm";

const { lastHandle } = vi.hoisted(() => ({ lastHandle: { current: null as null | { paste: ReturnType<typeof vi.fn>; focus: ReturnType<typeof vi.fn> } } }));

vi.mock("../../rpc", () => ({
	isElectrobun: false,
	api: {
		request: {
			getProjectPtyUrl: vi.fn().mockResolvedValue({ url: "ws://localhost:1234", created: true }),
			destroyProjectTerminal: vi.fn().mockResolvedValue(undefined),
			getProjectTerminalState: vi.fn().mockResolvedValue({ running: true, busyCommands: [] }),
			listExplorerDirectory: vi.fn().mockResolvedValue({ root: "/home/user/project", relPath: "", entries: [] }),
		},
	},
}));

// onReady hands the host a TerminalHandle; without it termHandle stays null and
// the touch input stack can never mount, whatever the gate says.
vi.mock("../../TerminalView", () => ({
	default: ({ onReady }: { onReady?: (handle: unknown) => void }) => {
		// In an effect, not during render — the host setState would land outside act().
		useEffect(() => {
			const handle = { focus: vi.fn(), blur: vi.fn(), paste: vi.fn(), scrollToBottom: vi.fn(), write: vi.fn() };
			lastHandle.current = handle;
			onReady?.(handle);
		}, [onReady]);
		return <div data-testid="terminal-view" />;
	},
}));

vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn() } }));

vi.mock("../ExtraKeyBar", () => ({
	default: () => <div data-testid="extra-key-bar" />,
}));


function terminalTree(projectId: string, onBack = vi.fn()) {
	return (
		<I18nProvider>
			<ProjectTerminal
				projectId={projectId}
				projectPath="/home/user/project"
				projectName="project"
				onBack={onBack}
			/>
		</I18nProvider>
	);
}

function renderTerminal(onBack = vi.fn()) {
	return { onBack, ...render(terminalTree("p1", onBack)) };
}

describe("ProjectTerminal - ending the session", () => {
	const request = vi.mocked(api.request, true);
	beforeEach(() => {
		vi.clearAllMocks();
		request.getProjectTerminalState.mockResolvedValue({ running: true, busyCommands: [] });
		request.destroyProjectTerminal.mockResolvedValue(undefined);
	});

	it("ends an idle shell without asking and returns to the board", async () => {
		const user = userEvent.setup();
		const { onBack } = renderTerminal();
		await screen.findByTestId("terminal-view");
		await user.click(screen.getByRole("button", { name: "End session" }));
		expect(confirm).not.toHaveBeenCalled();
		expect(request.destroyProjectTerminal).toHaveBeenCalledWith({ projectId: "p1" });
		expect(onBack).toHaveBeenCalledTimes(1);
	});

	it("names what still runs and keeps the session when the person cancels", async () => {
		request.getProjectTerminalState.mockResolvedValue({ running: true, busyCommands: ["vim", "node"] });
		vi.mocked(confirm).mockResolvedValue(false);
		const user = userEvent.setup();
		const { onBack } = renderTerminal();
		await screen.findByTestId("terminal-view");
		await user.click(screen.getByRole("button", { name: "End session" }));
		expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: "Still running: vim, node. Ending the session stops everything in it.", danger: true }));
		expect(request.destroyProjectTerminal).not.toHaveBeenCalled();
		expect(onBack).not.toHaveBeenCalled();
	});

	it("asks when the panes could not be read, and ends on confirm", async () => {
		request.getProjectTerminalState.mockResolvedValue({ running: true, busyCommands: null });
		vi.mocked(confirm).mockResolvedValue(true);
		const user = userEvent.setup();
		const { onBack } = renderTerminal();
		await screen.findByTestId("terminal-view");
		await user.click(screen.getByRole("button", { name: "End session" }));
		expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining("could not check") }));
		expect(request.destroyProjectTerminal).toHaveBeenCalledWith({ projectId: "p1" });
		expect(onBack).toHaveBeenCalledTimes(1);
	});

	it("leaves once when its own kill also reports the shell died", async () => {
		request.destroyProjectTerminal.mockImplementation(async () => {
			window.dispatchEvent(new CustomEvent("rpc:projectPtyDied", { detail: { projectId: "p1" } }));
		});
		const user = userEvent.setup();
		const { onBack } = renderTerminal();
		await screen.findByTestId("terminal-view");
		await user.click(screen.getByRole("button", { name: "End session" }));
		expect(onBack).toHaveBeenCalledTimes(1);
	});

	it("shows why opening failed and opens again from Try again", async () => {
		request.getProjectPtyUrl.mockRejectedValueOnce(new Error("no tmux server"));
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const user = userEvent.setup();
		renderTerminal();
		expect(await screen.findByText("Could not open the Repo terminal")).toBeInTheDocument();
		expect(screen.getByText("no tmux server")).toHaveClass("streamer-private");
		await user.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByTestId("terminal-view")).toBeInTheDocument();
		error.mockRestore();
	});
});
