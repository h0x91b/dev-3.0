import { act, fireEvent, render, screen } from "@testing-library/react";
import type { AutoHibernateSuggestion } from "../../shared/auto-hibernate";
import AutoHibernateSuggestionModal from "../components/AutoHibernateSuggestionModal";
import { I18nProvider } from "../i18n";
import { setDialogKeyboardGuardClock } from "../utils/dialog-keyboard-guard";

vi.mock("../rpc", () => ({ api: { request: { resolveTaskPrRef: vi.fn(async () => null) } } }));

const now = new Date("2026-11-01T10:00:00Z").getTime();
function suggestion(overrides: Partial<AutoHibernateSuggestion> = {}): AutoHibernateSuggestion {
	return {
		id: "suggestion-1", held: false, autoConfirmAt: now + 30_000,
		tasks: [
			{ taskId: "task-1", projectId: "project-1", title: "Fix the parser", projectName: "Compiler", lastActivityAt: now - 120 * 60_000, timeoutMinutes: 60 },
			{ taskId: "task-2", projectId: "project-2", title: "Refresh the docs", projectName: "Website", lastActivityAt: now - 90 * 60_000, timeoutMinutes: 60 },
		], ...overrides,
	};
}
function setup(value = suggestion(), respond = vi.fn(async () => {})) {
	const onPresent = vi.fn();
	const onHold = vi.fn();
	const props = { suggestion: value, onPresent, onHold, onRespond: respond };
	const result = render(<I18nProvider><AutoHibernateSuggestionModal {...props} /></I18nProvider>);
	return { ...result, ...props, rerenderSuggestion: (next: AutoHibernateSuggestion) => result.rerender(<I18nProvider><AutoHibernateSuggestionModal {...props} suggestion={next} /></I18nProvider>) };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(now);
	setDialogKeyboardGuardClock(() => Date.now());
});
afterEach(() => {
	vi.useRealTimers();
	setDialogKeyboardGuardClock(null);
});

it("renders the host deadline and never executes a hibernation from a client timer", () => {
	const { onRespond } = setup();
	expect(screen.getByTestId("auto-hibernate-countdown")).toHaveTextContent("0:30");
	act(() => vi.advanceTimersByTime(10_000));
	expect(screen.getByTestId("auto-hibernate-countdown")).toHaveTextContent("0:20");
	act(() => vi.advanceTimersByTime(30_000));
	expect(onRespond).not.toHaveBeenCalled();
});

it("holds before changing selection and submits only checked live tasks", async () => {
	const { onHold, onRespond, rerenderSuggestion } = setup();
	fireEvent.click(screen.getByRole("checkbox", { name: /Refresh the docs/ }));
	expect(onHold).toHaveBeenCalledTimes(1);
	expect(screen.getByRole("checkbox", { name: /Refresh the docs/ })).not.toBeChecked();
	rerenderSuggestion(suggestion({ tasks: [suggestion().tasks[0]], held: true, autoConfirmAt: null }));
	expect(screen.queryByRole("checkbox", { name: /Refresh the docs/ })).not.toBeInTheDocument();
	await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hibernate selected (1)" })));
	expect(onRespond).toHaveBeenCalledWith("hibernate", ["task-1"]);
});

it("prevents duplicate responses while pending and remains usable when the host reports an error", async () => {
	let reject: (error: Error) => void = () => {};
	const onRespond = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
	setup(suggestion(), onRespond);
	fireEvent.click(screen.getByRole("button", { name: "Hibernate selected (2)" }));
	fireEvent.click(screen.getByRole("button", { name: "Not now" }));
	expect(onRespond).toHaveBeenCalledTimes(1);
	await act(async () => reject(new Error("Connection lost")));
	expect(screen.getByRole("button", { name: "Not now" })).toBeEnabled();
});

it("does not treat a cursor passing over the dialog or a focus update as interaction", () => {
	const { onHold } = setup();
	fireEvent.pointerMove(screen.getByRole("dialog"));
	fireEvent.focus(screen.getByRole("checkbox", { name: /Fix the parser/ }));
	expect(onHold).not.toHaveBeenCalled();
	expect(screen.getByTestId("auto-hibernate-countdown")).toBeInTheDocument();
});


it("ticks only idle tasks under memory pressure and says what an unticked one would lose", async () => {
	const [idle, busy] = suggestion().tasks;
	const { onRespond } = setup(suggestion({
		autoConfirmAt: null,
		tasks: [{ ...idle, memory: { bytes: 1024 ** 3, state: "idle" } }, { ...busy, memory: { bytes: 4 * 1024 ** 3, state: "background", program: "python3" } }],
		pressure: { level: "critical", mainConsumer: { name: "fseventsd", bytes: 40 * 1024 ** 3 }, excluded: null },
	}));
	expect(screen.getByRole("checkbox", { name: /Fix the parser/ })).toBeChecked();
	expect(screen.getByRole("checkbox", { name: /Refresh the docs.*python3 is still running/ })).not.toBeChecked();
	expect(screen.getByTestId("memory-main-consumer")).toHaveTextContent("Restarting the Mac");
	await act(async () => fireEvent.click(screen.getByRole("button", { name: "Hibernate selected (1)" })));
	expect(onRespond).toHaveBeenCalledWith("hibernate", ["task-1"]);
});
