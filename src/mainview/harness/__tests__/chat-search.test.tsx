import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatHistoryNav, RevealResult } from "../../../shared/harness-history";
import type { HarnessHistoryHit, HarnessHistorySearchParams, HarnessHistorySearchResult } from "../../../shared/harness-history-search";
import { hasEscapeClaims } from "../../escape-claims";
import { I18nProvider } from "../../i18n";
import { ChatSearch, type OpenChatSearch } from "../ChatSearch";
import { CHAT_SEARCH_ATTR, chatSearchRanges, chatSearchTarget, FOUND_ROW_ATTR } from "../chat-search-highlight";

const request = vi.hoisted(() => ({ searchHarnessHistory: vi.fn(), cancelHarnessHistorySearch: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false, getRpcConnectionState: () => "connected" }));

const hit = (rank: number, over: Partial<HarnessHistoryHit> = {}): HarnessHistoryHit => ({ rank, entryId: `e${rank}`, at: "2026-12-01T10:00:00.000Z", speaker: "agent", matches: 1, before: `before ${rank} `, match: "needle", after: " after", ...over });

/** The host: `total` hits, answered in pages. */
function host(total: number, over: { sessionId?: string; hit?: (rank: number) => HarnessHistoryHit } = {}) {
	return async ({ start, limit = 50 }: HarnessHistorySearchParams): Promise<HarnessHistorySearchResult> => {
		const from = start ?? Math.max(0, total - limit);
		return { status: "ok", sessionId: over.sessionId ?? "s1", total, start: from, hits: Array.from({ length: Math.max(0, Math.min(limit, total - from)) }, (_, index) => (over.hit ?? hit)(from + index)) };
	};
}

const reveal = vi.fn<ChatHistoryNav["reveal"]>();
const nav: ChatHistoryNav = { reveal };
const openRef: { current: OpenChatSearch | null } = { current: null };

function Chat({ revision = "r1" }: { revision?: string }) {
	const viewRef = useRef<HTMLElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	const clickedInside = useRef(false);
	return (
		<I18nProvider>
			<section ref={viewRef}>
				<ChatSearch projectId="p1" taskId="t1" viewRef={viewRef} clickedInside={clickedInside} scrollRef={scrollRef} revision={revision} nav={nav} openRef={openRef} />
				<div ref={scrollRef} data-testid="scroller">
					<div data-entry-id="e4"><p data-chat-text="">a needle here</p></div>
					<div data-entry-id="e3" data-testid="row-e3"><p data-chat-text="">a pasted chip</p></div>
				</div>
				<textarea aria-label="Message" />
			</section>
			<input aria-label="Elsewhere" />
		</I18nProvider>
	);
}

const query = () => screen.getByRole("combobox", { name: "Search this chat" });
const count = () => screen.getByTestId("chat-search-count").textContent;

async function openAndType(user: ReturnType<typeof userEvent.setup>, text: string) {
	await user.click(screen.getByRole("textbox", { name: "Message" }));
	await user.keyboard("{Control>}f{/Control}");
	await user.type(query(), text);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
	reveal.mockResolvedValue("shown");
	request.searchHarnessHistory.mockImplementation(host(5));
	request.cancelHarnessHistorySearch.mockResolvedValue(undefined);
});
afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("opening and closing", () => {
	it("opens on the find shortcut in the chat, its message box included", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await user.click(screen.getByRole("textbox", { name: "Message" }));
		await user.keyboard("{Control>}f{/Control}");
		expect(document.activeElement).toBe(query());
	});

	it("leaves the shortcut alone outside the chat", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await user.click(screen.getByRole("textbox", { name: "Elsewhere" }));
		await user.keyboard("{Control>}f{/Control}");
		expect(screen.queryByTestId("chat-search")).toBeNull();
	});

	it("opens with the text typed after /find", async () => {
		render(<Chat />);
		act(() => openRef.current?.("needle"));
		await waitFor(() => expect(count()).toBe("5 messages"));
	});

	it("claims Escape while open", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await openAndType(user, "needle");
		expect(hasEscapeClaims()).toBe(true);
	});

	it("Escape closes it without moving the chat and gives focus back", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await openAndType(user, "needle");
		await waitFor(() => expect(count()).toBe("5 messages"));
		await user.keyboard("{Escape}");
		expect(screen.queryByTestId("chat-search")).toBeNull();
		expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message" }));
		expect(reveal).not.toHaveBeenCalled();
	});

	it("cancels the host's work when it closes", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await openAndType(user, "needle");
		await waitFor(() => expect(request.searchHarnessHistory).toHaveBeenCalled());
		await user.keyboard("{Escape}");
		const { view } = request.searchHarnessHistory.mock.calls[0][0] as HarnessHistorySearchParams;
		expect(request.cancelHarnessHistorySearch).toHaveBeenCalledWith({ projectId: "p1", taskId: "t1", view });
	});
});

describe("stepping", () => {
	it("Enter takes the newest message first, then an older one", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await openAndType(user, "needle");
		await waitFor(() => expect(count()).toBe("5 messages"));
		await user.keyboard("{Enter}");
		await waitFor(() => expect(count()).toBe("5/5"));
		await user.keyboard("{Enter}");
		await waitFor(() => expect(count()).toBe("4/5"));
		expect(reveal.mock.calls.map(([locator]) => locator)).toEqual([{ sessionId: "s1", entryId: "e4" }, { sessionId: "s1", entryId: "e3" }]);
	});

	it("goes round the ends", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await openAndType(user, "needle");
		await user.keyboard("{Shift>}{Enter}{/Shift}");
		await waitFor(() => expect(count()).toBe("1/5"));
		await user.keyboard("{Enter}");
		await waitFor(() => expect(count()).toBe("5/5"));
	});

	it("Enter right after typing waits for what was typed", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await openAndType(user, "needle{Enter}");
		await waitFor(() => expect(reveal).toHaveBeenCalledTimes(1));
		expect(request.searchHarnessHistory.mock.calls.map(([params]) => params.query)).toEqual(["needle"]);
	});

	it("reads the page of a rank it does not have", async () => {
		const user = userEvent.setup();
		request.searchHarnessHistory.mockImplementation(host(12_000));
		render(<Chat />);
		await openAndType(user, "needle");
		await waitFor(() => expect(count()).toBe("12000 messages"));
		await user.keyboard("{Shift>}{Enter}{/Shift}");
		await waitFor(() => expect(reveal).toHaveBeenCalledWith({ sessionId: "s1", entryId: "e0" }, expect.anything()));
	});

	it("a click picks a message and leaves focus in the query", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await openAndType(user, "needle");
		await user.click(await screen.findByRole("option", { name: /before 2/ }));
		await waitFor(() => expect(count()).toBe("3/5"));
		expect(document.activeElement).toBe(query());
	});

	it("says a message left the chat and searches again", async () => {
		const user = userEvent.setup();
		reveal.mockResolvedValue("gone");
		render(<Chat />);
		await openAndType(user, "needle");
		await user.keyboard("{Enter}");
		expect((await screen.findByRole("alert")).textContent).toBe("That message is no longer in this chat.");
		await waitFor(() => expect(request.searchHarnessHistory).toHaveBeenCalledTimes(2));
	});

	it("ignores a jump a newer one replaced", async () => {
		const user = userEvent.setup();
		let first: (result: RevealResult) => void = () => {};
		reveal.mockImplementationOnce(() => new Promise((resolve) => { first = resolve; }));
		render(<Chat />);
		await openAndType(user, "needle");
		await user.keyboard("{Enter}");
		await waitFor(() => expect(reveal).toHaveBeenCalledTimes(1));
		await user.keyboard("{Enter}");
		await waitFor(() => expect(count()).toBe("4/5"));
		await act(async () => first("failed"));
		expect(screen.queryByRole("alert")).toBeNull();
	});
});

describe("answers", () => {
	it("drops the answer of an older query that comes last", async () => {
		const user = userEvent.setup();
		const waiting = new Map<string, (result: HarnessHistorySearchResult) => void>();
		request.searchHarnessHistory.mockImplementation((params: HarnessHistorySearchParams) => new Promise((resolve) => waiting.set(params.query, resolve)));
		render(<Chat />);
		await openAndType(user, "one");
		await waitFor(() => expect(waiting.has("one")).toBe(true));
		await user.type(query(), "s");
		await waitFor(() => expect(waiting.has("ones")).toBe(true));
		await act(async () => waiting.get("ones")?.({ status: "ok", sessionId: "s1", total: 1, start: 0, hits: [hit(0)] }));
		await act(async () => waiting.get("one")?.({ status: "ok", sessionId: "s1", total: 9, start: 0, hits: [] }));
		expect(count()).toBe("1 message");
	});

	it("says what is not searched when nothing matches", async () => {
		const user = userEvent.setup();
		request.searchHarnessHistory.mockImplementation(host(0));
		render(<Chat />);
		await openAndType(user, "needle");
		expect(await screen.findByText(/Thinking and tool output are not searched/)).toBeTruthy();
	});

	it("offers another try after a failure", async () => {
		const user = userEvent.setup();
		request.searchHarnessHistory.mockRejectedValueOnce(new Error("boom"));
		render(<Chat />);
		await openAndType(user, "needle");
		await user.click(await screen.findByRole("button", { name: "Try again" }));
		await waitFor(() => expect(count()).toBe("5 messages"));
	});

	it("keeps the pick when messages are stored after it", async () => {
		const user = userEvent.setup();
		const { rerender } = render(<Chat />);
		await openAndType(user, "needle");
		await user.keyboard("{Enter}");
		await waitFor(() => expect(count()).toBe("5/5"));
		request.searchHarnessHistory.mockImplementation(host(7));
		rerender(<Chat revision="r2" />);
		await waitFor(() => expect(count()).toBe("5/7"));
		expect(reveal).toHaveBeenCalledTimes(1);
	});

	it("lets the pick go when the conversation restarts", async () => {
		const user = userEvent.setup();
		const { rerender } = render(<Chat />);
		await openAndType(user, "needle");
		await user.keyboard("{Enter}");
		await waitFor(() => expect(count()).toBe("5/5"));
		request.searchHarnessHistory.mockImplementation(host(6, { sessionId: "s2" }));
		rerender(<Chat revision="r2" />);
		await waitFor(() => expect(count()).toBe("6 messages"));
	});

	it("keeps only the rows in view in the page", async () => {
		const user = userEvent.setup();
		request.searchHarnessHistory.mockImplementation(host(12_000));
		render(<Chat />);
		await openAndType(user, "needle");
		await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(3));
		expect(screen.getAllByRole("option").length).toBeLessThan(20);
	});
});

describe("marks on the transcript", () => {
	const element = (html: string) => {
		const root = document.createElement("div");
		root.innerHTML = html;
		return root;
	};
	const texts = (html: string, text: string) => chatSearchRanges(element(html), text).map((range) => range.toString());

	it("matches Russian whatever its case", () => {
		expect(texts(`<p data-chat-text="">Ёжик и ЁЖИК</p>`, "ёжик")).toEqual(["Ёжик", "ЁЖИК"]);
	});

	it("matches across inline tags", () => {
		expect(texts(`<p data-chat-text="">run <strong>the</strong> tests</p>`, "run the tests")).toEqual(["run the tests"]);
	});

	it("never joins the words of two paragraphs", () => {
		expect(texts(`<div data-chat-text=""><p>foo</p><p>bar</p></div>`, "foobar")).toEqual([]);
	});

	it("leaves out thinking, tool output and what only names a row", () => {
		expect(texts(`<pre>needle</pre><article ${CHAT_SEARCH_ATTR}=""><span class="sr-only">needle</span><p>a needle</p></article>`, "needle")).toHaveLength(1);
	});

	it("aims a jump at the match, not at the row's start", () => {
		const row = element(`<p data-chat-text="">start<br>the needle</p>`);
		expect(chatSearchTarget(row, "needle")?.toString()).toBe("needle");
	});

	it("lays out the code block a jump lands in, which is skipped while off screen", () => {
		const row = element(`<div data-chat-text=""><div data-streamdown="code-block" style="content-visibility: auto"><code>needle</code></div></div>`);
		chatSearchTarget(row, "needle");
		expect(row.querySelector<HTMLElement>("[data-streamdown]")?.style.contentVisibility).toBe("visible");
	});

	it("moves the panel to the other edge when it covers the match", async () => {
		const user = userEvent.setup();
		const at = (top: number) => new DOMRect(0, top, 100, 50);
		vi.spyOn(Range.prototype, "getBoundingClientRect").mockReturnValue(at(10));
		vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
			return at(this.getAttribute("data-side") === "bottom" ? 500 : 0);
		});
		render(<Chat />);
		await openAndType(user, "needle");
		expect(screen.getByTestId("chat-search").getAttribute("data-side")).toBe("top");
		await user.keyboard("{Enter}{Enter}");
		await waitFor(() => expect(count()).toBe("4/5"));
		await waitFor(() => expect(screen.getByTestId("chat-search").getAttribute("data-side")).toBe("bottom"));
	});

	it("names no place in a row without a visible match", () => {
		expect(chatSearchTarget(element(`<p data-chat-text="">a pasted chip</p>`), "needle")).toBeNull();
	});

	it("marks the message itself when its match is not visible", async () => {
		const user = userEvent.setup();
		render(<Chat />);
		await openAndType(user, "needle");
		await user.keyboard("{Enter}{Enter}");
		await waitFor(() => expect(screen.getByTestId("row-e3").hasAttribute(FOUND_ROW_ATTR)).toBe(true));
		await user.keyboard("{Escape}");
		expect(within(screen.getByTestId("scroller")).getByTestId("row-e3").hasAttribute(FOUND_ROW_ATTR)).toBe(false);
	});
});
