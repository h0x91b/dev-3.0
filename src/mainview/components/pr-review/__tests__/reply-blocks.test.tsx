import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { HarnessReplyMarkdown } from "../markdown";
import { I18nProvider } from "../../../i18n";

const clipboard = vi.hoisted(() => ({ copyTextToClipboard: vi.fn(async (_text: string) => true) }));
vi.mock("../../../utils/clipboard", () => clipboard);
vi.mock("../../../rpc", () => ({ api: { request: { readHarnessImage: vi.fn(async () => ({ dataUrl: null })) } }, isElectrobun: false }));

function renderReply(body: string) {
	render(
		<I18nProvider>
			<HarnessReplyMarkdown body={body} projectId="p1" taskId="t1" />
		</I18nProvider>,
	);
	return screen.getByTestId("harness-reply-markdown");
}

beforeEach(() => {
	clipboard.copyTextToClipboard.mockReset();
	clipboard.copyTextToClipboard.mockResolvedValue(true);
});

afterEach(() => vi.useRealTimers());

describe("reply code blocks", () => {
	it("copies the fence's source and says so until the moment passes", async () => {
		vi.useFakeTimers();
		const reply = renderReply("```sh\nbun run lint\nbun run test\n```");
		const button = within(reply).getByTestId("harness-reply-code-copy");

		await act(async () => void fireEvent.click(button));

		expect(clipboard.copyTextToClipboard).toHaveBeenCalledWith("bun run lint\nbun run test");
		const shown = () => button.querySelector("[data-on]");
		expect(button).toHaveAttribute("data-state", "copied");
		expect(shown()).toHaveTextContent(/^Copied$/);
		// The name holds still on the focused button; only the status line announces the copy, once.
		expect(button).toHaveAccessibleName("Copy shell code");
		expect(screen.getByRole("status")).toHaveTextContent("Copied");

		await act(async () => void vi.advanceTimersByTime(1600));
		expect(button).not.toHaveAttribute("data-state");
		expect(shown()).toHaveTextContent(/^Copy$/);
		expect(screen.getByRole("status")).toBeEmptyDOMElement();
	});
});

