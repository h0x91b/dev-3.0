import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { startAutoClock } from "../../../../test-auto-clock";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatHistoryNav } from "../../../shared/harness-history";
import type { HarnessHistoryHit, HarnessHistorySearchParams, HarnessHistorySearchResult } from "../../../shared/harness-history-search";
import { I18nProvider } from "../../i18n";
import { ChatSearch, type OpenChatSearch } from "../ChatSearch";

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

describe("the find shortcut", () => {
	it("opens this chat's search from inside it, before a listener of the page that was there first", async () => {
		const page = vi.fn();
		const onKey = (event: KeyboardEvent) => event.ctrlKey && event.key === "f" && page();
		window.addEventListener("keydown", onKey);
		try {
			const user = userEvent.setup();
			render(<Chat />);
			await user.click(screen.getByRole("textbox", { name: "Message" }));
			await user.keyboard("{Control>}f{/Control}");
			expect(query()).toBeTruthy();
			expect(page).not.toHaveBeenCalled();
			await user.click(screen.getByRole("textbox", { name: "Elsewhere" }));
			await user.keyboard("{Control>}f{/Control}");
			expect(page).toHaveBeenCalledOnce();
		} finally {
			window.removeEventListener("keydown", onKey);
		}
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
});

describe("answers", () => {
	it("drops the answer of an older query that comes last", async () => {
		startAutoClock();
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
});

