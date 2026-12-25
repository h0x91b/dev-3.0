import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WaitingCard } from "../../../shared/waiting-cards";
import { byUrgency } from "../../../shared/waiting-cards";
import { I18nProvider } from "../../i18n";
import { DecisionDock, type DockedDecision, questionDecision } from "../DecisionDock";
import { JUMPED_ATTR } from "../user-jump";
import { useWaitingCardReveal } from "../useWaitingCardReveal";
import { CARD_ID_ATTR, useSeenCards, useWaitingCardPlace, useWaitingCards, WAITING_CARD_ATTR } from "../waiting-cards";
import { WaitingLine } from "../WaitingLine";

const request = vi.hoisted(() => ({ getWaitingCards: vi.fn(), putAwayMessageOffer: vi.fn(), answerPermission: vi.fn(), sendMessageOffer: vi.fn() }));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock("../../toast", () => ({ toast: { error: toastError } }));

const permission = (n: number, over: object = {}): WaitingCard => ({ kind: "permission", key: `permission:r${n}`, cardId: `c${n}`, entryId: `e${n}`, ask: "command", since: `2026-12-25T10:0${n}:00.000Z`, task: { projectId: "p1", taskId: `t${n}`, seq: n, variantIndex: null, title: `Task ${n}` }, ...over });
const offer = (n: number): WaitingCard => ({ ...permission(n), kind: "offer", key: `offer:o${n}`, cardId: `o${n}` }) as WaitingCard;

beforeEach(() => {
	for (const mock of Object.values(request)) mock.mockReset();
	request.putAwayMessageOffer.mockResolvedValue(undefined);
	toastError.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("byUrgency", () => {
	it("puts what runs out first, then other requests, then unsent messages, the oldest first in each", () => {
		const soon = permission(5, { until: "2026-12-25T10:15:00.000Z" });
		expect([offer(2), permission(3), offer(1), permission(1), soon].sort(byUrgency).map(({ key }) => key)).toEqual(["permission:r5", "permission:r1", "permission:r3", "offer:o1", "offer:o2"]);
	});
});

describe("the line for cards out of sight", () => {
	const onShow = vi.fn();
	const onGone = vi.fn();
	const ui = (cards: readonly WaitingCard[], decisions: readonly DockedDecision[] = [], newest: string | null = null) => (
		<I18nProvider>
			<DecisionDock taskId="t" decisions={decisions} away={cards.length ? { count: cards.length, urgent: cards[0].kind === "permission", line: <WaitingLine key="away" cards={cards} newest={newest} projectId="p1" taskId="t" onShow={onShow} onGone={onGone} /> } : null} onEmpty={onGone} />
		</I18nProvider>
	);
	const show = () => screen.getByTestId("waiting-line-show");
	beforeEach(() => {
		onShow.mockReset();
		onGone.mockReset();
	});

	it("names the request, its task and the time it has left, and only takes the reader to it", () => {
		render(ui([permission(7, { until: new Date(Date.now() + 7.5 * 60_000).toISOString() })]));
		expect(show()).toHaveTextContent("#7 asks for permissionTask 78 min left");
		expect(screen.queryByTestId("waiting-line-position")).toBeNull();
		expect(screen.queryByTestId("waiting-line-next")).toBeNull();
		// A request cannot be put away: its agent stands still.
		expect(screen.queryByTestId("waiting-line-put-away")).toBeNull();
		expect(screen.getAllByRole("button")).toHaveLength(1);
		fireEvent.click(show());
		expect(onShow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: "permission:r7" }));
		expect(request.answerPermission).not.toHaveBeenCalled();
	});

	it("goes on to the next one with each click, also as the shown one leaves and comes back, and around", () => {
		const all = [permission(1), permission(2), offer(3)];
		const { rerender } = render(ui(all));
		const visited = () => onShow.mock.calls.map(([card]) => card.key);
		expect(show()).toHaveTextContent("1 of 3");
		for (const shown of [0, 1, 2]) {
			fireEvent.click(show());
			expect(visited()).toEqual(all.slice(0, shown + 1).map(({ key }) => key));
			// It is on screen now, and those before it are not.
			rerender(ui(all.filter((_, index) => index !== shown)));
		}
		fireEvent.click(show());
		expect(visited()).toEqual(["permission:r1", "permission:r2", "offer:o3", "permission:r1"]);
	});

	it("names a request that came meanwhile, not what stood next in the round before it", () => {
		const { rerender } = render(ui([permission(1), offer(3)]));
		fireEvent.click(show());
		rerender(ui([permission(1), offer(3)]));
		expect(show()).toHaveTextContent("#3");
		rerender(ui([permission(2), permission(1), offer(3)], [], "permission:r2"));
		expect(show()).toHaveTextContent("#2");
	});

	it("names the next one on the arrow without moving the chat", () => {
		render(ui([permission(1), offer(2)]));
		fireEvent.click(screen.getByTestId("waiting-line-next"));
		expect(show()).toHaveTextContent("Message to #2 not sentTask 22 of 2");
		expect(onShow).not.toHaveBeenCalled();
		fireEvent.click(show());
		expect(onShow).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: "offer:o2" }));
	});

	it("puts an offer away without sending it, moves focus on when the line goes, and says when it failed", async () => {
		const { rerender } = render(ui([offer(2)]));
		const away = screen.getByRole("button", { name: "Stop reminding me about the message to #2" });
		away.focus();
		request.putAwayMessageOffer.mockRejectedValueOnce(new Error("offline"));
		await act(async () => void fireEvent.click(away));
		expect(toastError).toHaveBeenCalledWith("Could not put this away: offline");
		await act(async () => void fireEvent.click(away));
		expect(request.putAwayMessageOffer).toHaveBeenLastCalledWith({ projectId: "p1", taskId: "t", offerId: "o2" });
		expect(request.sendMessageOffer).not.toHaveBeenCalled();
		rerender(ui([]));
		await waitFor(() => expect(onGone).toHaveBeenCalledOnce());
		expect(screen.queryByTestId("harness-decision-dock")).toBeNull();
	});

	it("shares the bar with a question: a request above it, an unsent message under it, one count", () => {
		const question = [{ key: questionDecision("q"), label: "Which port?", card: <p>card</p> }];
		const { rerender } = render(ui([permission(1), permission(2)], question));
		const order = () => {
			const line = screen.getByTestId("waiting-line");
			return line.compareDocumentPosition(screen.getByText("card")) & Node.DOCUMENT_POSITION_FOLLOWING ? "above" : "under";
		};
		expect(screen.getAllByTestId("harness-decision-dock")).toHaveLength(1);
		expect(screen.getByRole("heading", { name: "Needs you · 3" })).toBeInTheDocument();
		expect(order()).toBe("above");
		rerender(ui([offer(1)], question));
		expect(order()).toBe("under");
	});
});

describe("what waits, read once for every place that shows it", () => {
	const answer = (cards: { permission?: WaitingCard[]; offer?: WaitingCard[] }) => request.getWaitingCards.mockImplementation(async ({ kind }: { kind: "permission" | "offer" }) => cards[kind] ?? []);
	const event = (name: string, detail: object) => act(() => void window.dispatchEvent(new CustomEvent(`rpc:${name}`, { detail })));

	it("shares one read between two views and follows the host's news", async () => {
		vi.useFakeTimers();
		answer({ permission: [permission(1)], offer: [offer(2)] });
		const bar = renderHook(() => useWaitingCards("p1", "t"));
		const panel = renderHook(() => useWaitingCards("p1", "t"));
		await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
		expect(request.getWaitingCards).toHaveBeenCalledTimes(2);
		expect(bar.result.current.map(({ key }) => key)).toEqual(["permission:r1", "offer:o2"]);
		expect(panel.result.current).toBe(bar.result.current);
		answer({ offer: [offer(2)] });
		event("permissionCardChanged", { taskId: "other", cardId: "c1" });
		event("permissionCardChanged", { taskId: "t", cardId: "c1" });
		await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
		expect(bar.result.current.map(({ key }) => key)).toEqual(["offer:o2"]);
		expect(request.getWaitingCards).toHaveBeenCalledTimes(3);
		// The recipient moved on: the message fits no longer.
		answer({});
		event("taskUpdated", { task: { id: "t2" } });
		await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
		expect(panel.result.current).toEqual([]);
	});

	it("reads an open request again by itself: an answer in the terminal is announced late", async () => {
		vi.useFakeTimers();
		answer({ permission: [permission(1)] });
		const { result, unmount } = renderHook(() => useWaitingCards("p1", "t"));
		await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
		answer({});
		await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
		expect(result.current).toEqual([]);
		const reads = request.getWaitingCards.mock.calls.length;
		await act(async () => void (await vi.advanceTimersByTimeAsync(120_000)));
		unmount();
		expect(request.getWaitingCards).toHaveBeenCalledTimes(reads);
	});
});

describe("a request on screen", () => {
	it("counts as seen from half of it on, or a good part of a long one, until it leaves", () => {
		let notify!: (entry: object) => void;
		vi.stubGlobal("IntersectionObserver", class {
			constructor(callback: (entries: object[]) => void) { notify = (entry) => callback([entry]); }
			observe() {}
			disconnect() {}
		});
		try {
			const Card = () => <div {...useWaitingCardPlace("permission:r1")} />;
			const seen = renderHook(() => useSeenCards());
			const { unmount, container } = render(<Card />);
			expect(container.querySelector(`[${WAITING_CARD_ATTR}="permission:r1"]`)).not.toBeNull();
			const at = (intersectionRatio: number, height: number) => act(() => notify({ intersectionRatio, intersectionRect: { height } }));
			at(0.2, 80);
			expect(seen.result.current.size).toBe(0);
			at(0.2, 220);
			expect([...seen.result.current]).toEqual(["permission:r1"]);
			at(0, 0);
			expect(seen.result.current.size).toBe(0);
			at(0.6, 90);
			expect(seen.result.current.size).toBe(1);
			unmount();
			expect(seen.result.current.size).toBe(0);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe("useWaitingCardReveal", () => {
	function open() {
		const scroller = document.body.appendChild(document.createElement("div"));
		const stream = scroller.appendChild(document.createElement("div"));
		const box = (attributes: Record<string, string>, parent: Element = stream) => {
			const element = document.createElement("div");
			for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
			element.append(document.createElement("button"));
			element.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
			return parent.appendChild(element);
		};
		const view = { current: { isFollowing: () => true, centre: vi.fn(), jumpToLatest: vi.fn(), scroller: () => scroller, stream: () => stream } };
		const paging = { onJump: vi.fn(), nav: { reveal: vi.fn(async (_locator: object, _options?: object): Promise<string> => "shown") } };
		const onFailed = vi.fn();
		const hook = renderHook(() => useWaitingCardReveal({ projectId: "p1", taskId: "t", sessionId: "s", paging: paging as never, view: view as never, onFailed }));
		return { ...hook, view, paging, onFailed, box, reveal: (card: WaitingCard) => act(async () => hook.result.current.reveal(card)) };
	}
	afterEach(() => document.body.replaceChildren());

	it("centres, marks and focuses a loaded card, never one of its buttons", async () => {
		const chat = open();
		const card = chat.box({ [WAITING_CARD_ATTR]: "permission:r1" });
		const clicked = vi.fn();
		card.querySelector("button")?.addEventListener("click", clicked);
		await chat.reveal(permission(1));
		expect(chat.view.current.centre).toHaveBeenCalledExactlyOnceWith(card);
		expect(chat.paging.onJump).toHaveBeenCalledOnce();
		expect(card).toHaveFocus();
		expect(card.hasAttribute(JUMPED_ATTR)).toBe(true);
		expect(clicked).not.toHaveBeenCalled();
		expect(chat.paging.nav.reveal).not.toHaveBeenCalled();
	});

	it("loads the part of the history that shows it, then waits for its request to be drawn", async () => {
		const chat = open();
		chat.paging.nav.reveal.mockImplementation(async () => {
			chat.box({ [CARD_ID_ATTR]: "c1" });
			return "shown";
		});
		await chat.reveal(permission(1));
		expect(chat.paging.nav.reveal).toHaveBeenCalledWith({ sessionId: "s", entryId: "e1" }, expect.anything());
		expect(chat.view.current.centre).not.toHaveBeenCalled();
		const drawn = chat.box({ [WAITING_CARD_ATTR]: "permission:r1" });
		await waitFor(() => expect(drawn).toHaveFocus());
		expect(chat.view.current.centre).toHaveBeenCalledExactlyOnceWith(drawn);
	});

	it("leaves the reader alone once they scrolled away meanwhile", async () => {
		const chat = open();
		await chat.reveal(permission(1));
		act(() => chat.result.current.onMove());
		const drawn = chat.box({ [WAITING_CARD_ATTR]: "permission:r1" });
		await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
		expect(drawn).not.toHaveFocus();
		expect(chat.view.current.centre).not.toHaveBeenCalled();
	});

	it("asks where a card is that was not stored when the list was read, and says when it is nowhere", async () => {
		const chat = open();
		request.getWaitingCards.mockResolvedValueOnce([permission(1)]);
		chat.paging.nav.reveal.mockResolvedValueOnce("gone");
		await chat.reveal(permission(1, { entryId: null }));
		expect(chat.paging.nav.reveal).toHaveBeenCalledWith({ sessionId: "s", entryId: "e1" }, expect.anything());
		expect(chat.onFailed).toHaveBeenCalledOnce();
	});
});
