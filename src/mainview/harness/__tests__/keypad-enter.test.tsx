import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type HarnessConversation, PASTE_CHIP_MIN_LINES } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _resetComposerMemory } from "../HarnessComposer";
import { _resetComposerPastes } from "../composer-pastes";

const request = vi.hoisted(() => ({
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	steerHarnessMessage: vi.fn(),
	listHarnessModels: vi.fn(),
	listHarnessSkills: vi.fn(),
	listExtensions: vi.fn(),
	getHarnessUsage: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: true }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

installImmediateIntersectionObserver();

const ETX = "\u0003";
const RETURN = { key: "Enter", code: "Enter", location: 0 };
const KEYPAD = { key: "Enter", code: "NumpadEnter", location: 3 };
const KEYS = [["Return", RETURN], ["keypad Enter", KEYPAD]] as const;

const box = () => screen.getByTestId("harness-composer-input") as HTMLTextAreaElement;

/** The browser's own edit: beforeinput, then the text and one input event unless a listener refused it. */
function edit(inputType: string, data: string | null, text: string, isComposing = false): boolean {
	const field = box();
	const allowed = field.dispatchEvent(new InputEvent("beforeinput", { inputType, data, isComposing, bubbles: true, cancelable: true }));
	if (!allowed) return false;
	const caret = field.selectionStart;
	// The prototype's setter: React must see this as the browser's edit, not as its own write.
	Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, field.value.slice(0, caret) + text + field.value.slice(field.selectionEnd));
	field.setSelectionRange(caret + text.length, caret + text.length);
	field.dispatchEvent(new InputEvent("input", { inputType, data, isComposing, bubbles: true }));
	return true;
}

/** One keystroke as macOS WKWebView delivers it: only Shift+keypad Enter types its raw character. */
function press(key: typeof RETURN | typeof KEYPAD, mods: KeyboardEventInit = {}): void {
	if (!fireEvent.keyDown(box(), { ...key, ...mods })) return;
	act(() => {
		if (key === KEYPAD && mods.shiftKey) edit("insertText", ETX, ETX);
		else edit("insertLineBreak", null, "\n");
	});
}

function type(value: string, start = value.length, end = start): void {
	fireEvent.change(box(), { target: { value } });
	box().setSelectionRange(start, end);
	fireEvent.select(box());
}

async function renderView(over: Partial<HarnessConversation> = {}) {
	request.getHarnessConversation.mockResolvedValue({
		messages: [], truncated: false, sessionId: "session-1", runningRunId: null, runningMessage: null, runStarts: {}, runStats: {},
		interrupted: false, newerVersion: false, queued: 0, queue: { items: [], together: true, held: false, waitsFor: null },
		questions: { open: [], settled: [] }, approval: null, extensionFailure: null, unsentTurn: null,
		composer: { account: { id: "acc-1", label: "Work", email: null, signedIn: true, status: "ready" }, choice: { accountId: "acc-1", model: { provider: "fake", id: "fake-model" }, thinkingLevel: null } },
		...over,
	} satisfies HarnessConversation);
	render(
		<I18nProvider>
			<HarnessConversationView projectId="p1" taskId="t1" navigate={vi.fn()} />
		</I18nProvider>,
	);
	await screen.findByTestId("harness-composer");
}

const execCommand = vi.fn((command: string) => command === "insertLineBreak" && edit("insertLineBreak", null, "\n"));

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	_resetComposerPastes();
	Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
	request.sendHarnessMessage.mockResolvedValue({ runId: "run-1" });
	request.steerHarnessMessage.mockResolvedValue({ mode: "steered" });
	request.listHarnessModels.mockResolvedValue([{ provider: "fake", id: "fake-model", name: "Fake", images: true }]);
	request.listHarnessSkills.mockResolvedValue({ scope: "own:", skills: [] });
	request.listExtensions.mockResolvedValue({ enabled: true, extensions: [] });
	request.getHarnessUsage.mockResolvedValue({ tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextTokens: null, model: null, costUsd: null, subscription: false, replies: 0 });
});
afterEach(() => {
	Reflect.deleteProperty(document, "execCommand");
});

describe("keypad Enter in the dev3 Agent composer does what Return does", () => {
	it.each(KEYS)("Shift+%s puts one line break at the caret, and each repeat one more", async (_name, key) => {
		await renderView();
		type("багбаг", 3);
		press(key, { shiftKey: true });
		expect(box().value).toBe("баг\nбаг");
		expect(box().selectionStart).toBe(4);
		press(key, { shiftKey: true, repeat: true });
		expect(box().value).toBe("баг\n\nбаг");
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it.each(KEYS)("Shift+%s replaces the selection", async (_name, key) => {
		await renderView();
		type("one two three", 3, 8);
		press(key, { shiftKey: true });
		expect(box().value).toBe("one\nthree");
	});

	it.each(KEYS)("%s sends once, with the line breaks and no control character", async (_name, key) => {
		await renderView();
		type("багбаг", 3);
		press(key, { shiftKey: true });
		press(key);
		press(key);
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledOnce());
		expect(request.sendHarnessMessage.mock.calls[0][0].text).toBe("баг\nбаг");
	});

	it.each(KEYS.flatMap(([name, key]) => (["metaKey", "ctrlKey", "altKey"] as const).map((mod) => [mod, name, key] as const)))("%s+%s sends once", async (mod, _name, key) => {
		await renderView();
		type("go");
		press(key, { [mod]: true });
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledOnce());
		expect(box().value).not.toContain(ETX);
	});

	it.each(KEYS)("while a run works, Shift+%s breaks the line and the bare key steers once", async (_name, key) => {
		await renderView({ runningRunId: "run-9" });
		type("also");
		press(key, { shiftKey: true });
		expect(box().value).toBe("also\n");
		press(key);
		await waitFor(() => expect(request.steerHarnessMessage).toHaveBeenCalledOnce());
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it.each(KEYS)("with suggestions open, %s accepts one and Shift breaks the line instead", async (_name, key) => {
		await renderView();
		type("/mo");
		await screen.findByTestId("harness-suggestions");
		press(key);
		expect(box().value).toBe("/model ");
		type("/mo");
		press(key, { shiftKey: true });
		expect(box().value).toBe("/mo\n");
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it.each(KEYS)("%s that confirms an IME composition neither sends nor breaks the line", async (_name, key) => {
		await renderView();
		type("にほん");
		expect(fireEvent.keyDown(box(), { ...key, isComposing: true, keyCode: 229 })).toBe(true);
		act(() => void edit("insertCompositionText", "日本", "日本", true));
		expect(box().value).toBe("にほん日本");
		expect(execCommand).not.toHaveBeenCalled();
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	});

	it("only the lone keystroke is swapped: pasted, dropped, composed and longer text keeps its characters", async () => {
		await renderView();
		for (const [inputType, data, composing] of [["insertFromPaste", ETX, false], ["insertFromDrop", ETX, false], ["insertText", ETX, true], ["insertText", `a${ETX}b`, false]] as const) {
			type("");
			act(() => void edit(inputType, data, data, composing));
			expect(box().value).toBe(data);
		}
		expect(execCommand).not.toHaveBeenCalled();
	});

	it("a long paste is still a card, and its text is untouched", async () => {
		await renderView();
		const text = Array.from({ length: PASTE_CHIP_MIN_LINES }, (_, i) => `row ${i}${ETX}`).join("\n");
		fireEvent.paste(box(), { clipboardData: { files: [], types: ["text/plain"], getData: () => text } });
		press(KEYPAD);
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledOnce());
		expect(JSON.stringify(request.sendHarnessMessage.mock.calls[0][0])).toContain(JSON.stringify(text).slice(1, -1));
	});
});
