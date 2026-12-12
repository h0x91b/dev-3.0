import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessConversation, HarnessConversationEvent } from "../../../shared/harness-conversation";
import HarnessConversationView from "../../components/HarnessConversationView";
import { HarnessReplyMarkdown } from "../../components/pr-review/markdown";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { HARNESS_EVENT } from "../useHarnessConversation";

const request = vi.hoisted(() => ({
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	abortHarnessTurn: vi.fn(),
	listHarnessModels: vi.fn(),
	setHarnessComposerChoice: vi.fn(),
}));

vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));

// The real renderer, counted: a streamed delta must not re-render the replies that are already finished.
vi.mock("../../components/pr-review/markdown", async (importOriginal) => {
	const original = await importOriginal<typeof import("../../components/pr-review/markdown")>();
	return { ...original, HarnessReplyMarkdown: vi.fn(original.HarnessReplyMarkdown) };
});

installImmediateIntersectionObserver();

const ids = { projectId: "p1", taskId: "t1" };
const choice = { accountId: "acc-1", model: { provider: "fake", id: "fake-markdown" } };

function conversation(over: Partial<HarnessConversation> = {}): HarnessConversation {
	return {
		messages: [],
		truncated: false,
		runningRunId: null,
		runningReply: null,
		composer: { accounts: [{ id: "acc-1", label: "Work", signedIn: true }], choice },
		...over,
	};
}

function renderView(navigate = vi.fn()) {
	render(
		<I18nProvider>
			<HarnessConversationView projectId={ids.projectId} taskId={ids.taskId} navigate={navigate} />
		</I18nProvider>,
	);
	return navigate;
}

type EventBody = HarnessConversationEvent extends infer E ? (E extends unknown ? Omit<E, "projectId" | "taskId"> & { taskId?: string } : never) : never;

function push(event: EventBody) {
	act(() => {
		window.dispatchEvent(new CustomEvent(HARNESS_EVENT, { detail: { ...ids, ...event } }));
	});
}

const input = () => screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;

beforeEach(() => {
	vi.clearAllMocks();
	request.getHarnessConversation.mockResolvedValue(conversation());
	request.sendHarnessMessage.mockResolvedValue({ runId: "run-1" });
	request.abortHarnessTurn.mockResolvedValue({ aborted: true });
});

describe("HarnessReplyMarkdown", () => {
	it("renders the agent's Markdown and strips scripts, frames and javascript: links", () => {
		render(
			<I18nProvider>
				<HarnessReplyMarkdown
					{...ids}
					body={'**bold** <script>alert(1)</script> <iframe src="https://evil.example"></iframe> <img src="x" onerror="alert(2)">\n\n[unsafe](javascript:alert(3)) [docs](https://example.com)'}
				/>
			</I18nProvider>,
		);
		const reply = screen.getByTestId("harness-reply-markdown");
		expect(reply.querySelector("strong")?.textContent).toBe("bold");
		expect(reply.querySelector("script")).toBeNull();
		expect(reply.querySelector("iframe")).toBeNull();
		expect(reply.querySelector("[onerror]")).toBeNull();
		expect(screen.getByText(/unsafe/).closest("a")).toBeNull();
		expect(screen.getByRole("link", { name: "docs" })).toHaveAttribute("href", "https://example.com/");
	});
});

describe("HarnessReplyMarkdown images", () => {
	const body = [
		"![chart](http://127.0.0.1:9/pixel.png?secret=TOP) inline",
		"",
		"![ref][logo]",
		"",
		"![](../../../api/x.png)",
		"",
		"[logo]: https://tracker.example/ref.png",
	].join("\n");

	it.each([false, true])("never fetches an image, remote, reference-style or relative (streaming: %s)", (streaming) => {
		render(
			<I18nProvider>
				<HarnessReplyMarkdown {...ids} body={body} streaming={streaming} />
			</I18nProvider>,
		);
		const reply = screen.getByTestId("harness-reply-markdown");
		expect(reply.querySelector("img")).toBeNull();
		expect(reply.querySelector("[src]")).toBeNull();
		expect(screen.getByRole("link", { name: "Image: chart" })).toHaveAttribute("href", "http://127.0.0.1:9/pixel.png?secret=TOP");
		// A same-origin path would carry the remote session's cookie: it is shown, never linked.
		const relative = screen.getByText("Image: ../../../api/x.png");
		expect(relative.closest("a")).toBeNull();
	});

	it("follows a reference-style image only as a link once its definition is in the same text", () => {
		render(
			<I18nProvider>
				<HarnessReplyMarkdown {...ids} body={body} />
			</I18nProvider>,
		);
		expect(screen.getByRole("link", { name: "Image: ref" })).toHaveAttribute("href", "https://tracker.example/ref.png");
	});
});

describe("HarnessConversationView", () => {
	it("shows a load failure with a retry that reads the conversation again", async () => {
		request.getHarnessConversation.mockRejectedValueOnce(new Error("The own harness is off"));
		renderView();
		expect(await screen.findByRole("alert")).toHaveTextContent("Could not load the conversation: The own harness is off");
		expect(screen.queryByRole("textbox")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByRole("heading", { name: "Start the conversation" })).toBeInTheDocument();
		expect(screen.getByText("Messages go to fake/fake-markdown on Work.")).toBeInTheDocument();
	});

	it("renders the stored transcript, and says when older messages are left out", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				truncated: true,
				messages: [
					{ id: "u1", role: "user", text: "Explain *this*", at: "" },
					{ id: "a1", role: "assistant", text: "It is **fine**", at: "" },
					{ id: "a2", role: "assistant", text: "", at: "", error: "401 from the provider" },
				],
			}),
		);
		renderView();
		expect(await screen.findByText("Explain *this*")).toBeInTheDocument();
		expect(screen.getAllByTestId("harness-agent-message")[0].querySelector("strong")?.textContent).toBe("fine");
		expect(screen.getByText("This reply failed: 401 from the provider")).toBeInTheDocument();
		expect(screen.getByText("Older messages are not shown")).toBeInTheDocument();
	});

	it("sends on Enter, keeps Shift+Enter for a newline, and streams the reply", async () => {
		renderView();
		await screen.findByRole("heading", { name: "Start the conversation" });
		const send = screen.getByRole("button", { name: "Send" });
		expect(send).toBeDisabled();
		fireEvent.change(input(), { target: { value: "hello" } });
		fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
		fireEvent.keyDown(input(), { key: "Enter" });
		await waitFor(() => expect(request.sendHarnessMessage).toHaveBeenCalledWith({ ...ids, text: "hello" }));
		await waitFor(() => expect(input().value).toBe(""));

		push({ runId: "run-1", kind: "turn-started", prompt: "hello", at: "" });
		expect(screen.getByTestId("harness-working")).toBeInTheDocument();
		push({ runId: "run-1", kind: "assistant-delta", delta: "Hi **th" });
		push({ runId: "run-1", kind: "assistant-delta", delta: "ere**" });
		expect(screen.getByTestId("harness-reply-markdown").querySelector("strong")?.textContent).toBe("there");
		// Another task's events never land here.
		push({ runId: "run-1", kind: "assistant-delta", delta: "LEAK", taskId: "t2" });
		expect(screen.queryByText(/LEAK/)).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "Stop" }));
		expect(request.abortHarnessTurn).toHaveBeenCalledWith(ids);

		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: [
					{ id: "u1", role: "user", text: "hello", at: "" },
					{ id: "a1", role: "assistant", text: "Hi **there**", at: "", stopped: true },
				],
			}),
		);
		push({ runId: "run-1", kind: "turn-ended", outcome: "aborted" });
		await waitFor(() => expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument());
		// Said once, under the reply it cut short, and not as a failure.
		expect(within(screen.getByTestId("harness-transcript")).getAllByText("Stopped")).toHaveLength(1);
		expect(screen.queryByTestId("harness-turn-end")).toBeNull();
		expect(screen.queryByText(/This reply failed/)).toBeNull();
		expect(screen.getAllByTestId("harness-user-message")).toHaveLength(1);
	});

	it("keeps the draft and says why when a message is refused", async () => {
		request.sendHarnessMessage.mockRejectedValueOnce(new Error("Another turn of this task is running"));
		renderView();
		await screen.findByRole("heading", { name: "Start the conversation" });
		fireEvent.change(input(), { target: { value: "keep me" } });
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		expect(await screen.findByTestId("harness-send-error")).toHaveTextContent("Not sent: Another turn of this task is running");
		expect(input().value).toBe("keep me");
	});

	it("shows Stop for a turn already running when the view opens", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ runningRunId: "run-9" }));
		renderView();
		fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
		expect(request.abortHarnessTurn).toHaveBeenCalledWith(ids);
		expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
	});

	it("disables the composer without a signed-in pi account and points to Settings → Accounts", async () => {
		request.getHarnessConversation.mockResolvedValue(conversation({ composer: { accounts: [], choice: null } }));
		const navigate = renderView();
		expect(await screen.findByText("No pi account is signed in.")).toBeInTheDocument();
		expect(input()).toBeDisabled();
		expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
		fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
		expect(request.sendHarnessMessage).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Open Settings → Accounts" }));
		expect(navigate).toHaveBeenCalledWith({ screen: "settings", section: "accounts" });
	});
	it("does not re-render finished replies while the live one streams", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				messages: [
					{ id: "u1", role: "user", text: "first", at: "" },
					{ id: "a1", role: "assistant", text: "Stored reply", at: "" },
				],
			}),
		);
		renderView();
		await screen.findByText("Stored reply");
		push({ runId: "run-1", kind: "turn-started", prompt: "again", at: "" });
		const rendered = vi.mocked(HarnessReplyMarkdown);
		const storedRenders = () => rendered.mock.calls.filter(([props]) => props.body === "Stored reply").length;
		const before = storedRenders();
		for (const delta of ["a", "b", "c", "d"]) push({ runId: "run-1", kind: "assistant-delta", delta });
		expect(screen.getByText("abcd")).toBeInTheDocument();
		expect(storedRenders()).toBe(before);
	});

	it("opens mid-reply on the text streamed so far and continues it from the next push", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({
				runningRunId: "run-9",
				runningReply: "The beginning, ",
				messages: [{ id: "u1", role: "user", text: "long one", at: "" }],
			}),
		);
		renderView();
		expect(await screen.findByText("The beginning,")).toBeInTheDocument();
		push({ runId: "run-9", kind: "assistant-delta", delta: "and the rest" });
		expect(screen.getByText("The beginning, and the rest")).toBeInTheDocument();
		expect(screen.queryByTestId("harness-working")).toBeNull();
	});

	it("gives Send and the pickers a 44px target on touch and narrow screens", async () => {
		request.getHarnessConversation.mockResolvedValue(
			conversation({ composer: { accounts: [{ id: "acc-1", label: "Work", signedIn: true }, { id: "acc-2", label: "Home", signedIn: true }], choice } }),
		);
		renderView();
		await screen.findByRole("heading", { name: "Start the conversation" });
		for (const control of [screen.getByRole("button", { name: "Send" }), screen.getByRole("button", { name: "Model" }), screen.getByRole("combobox", { name: "Account" })]) {
			// In px: the app scales rem down on a phone, so a rem height would land well under 44px.
			expect(control.className).toContain("max-sm:min-h-[44px]");
			expect(control.className).toContain("[@media(pointer:coarse)]:min-h-[44px]");
		}
	});

	it("lists models again on every open, shows provider/id in the trigger, and says when a pick is not saved", async () => {
		request.listHarnessModels.mockResolvedValue([
			{ provider: "fake", id: "fake-text", name: "Fake text" },
			{ provider: "fake", id: "fake-markdown", name: "Fake markdown" },
		]);
		request.setHarnessComposerChoice.mockRejectedValueOnce(new Error("Unknown pi account acc-1"));
		renderView();
		await screen.findByRole("heading", { name: "Start the conversation" });
		const trigger = screen.getByRole("button", { name: "Model" });
		expect(trigger).toHaveTextContent("fake/fake-markdown");
		fireEvent.click(trigger);
		const option = await screen.findByRole("option", { name: /Fake text/ });
		// The list names each model; the trigger keeps provider/id, as it shows before any list is loaded.
		expect(option).toHaveTextContent("fake/fake-text");
		expect(trigger).toHaveTextContent("fake/fake-markdown");
		expect(trigger).not.toHaveTextContent("Fake markdown");
		fireEvent.click(option);
		expect(await screen.findByTestId("harness-send-error")).toHaveTextContent("Could not change the choice: Unknown pi account acc-1");
		fireEvent.click(trigger);
		await waitFor(() => expect(request.listHarnessModels).toHaveBeenCalledTimes(2));
	});
});
