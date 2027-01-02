import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { HarnessAwayEntry } from "../../../shared/harness-away";
import { parseNewsQuote } from "../../../shared/harness-news-quote";
import HarnessConversationView from "../../components/HarnessConversationView";
import { I18nProvider } from "../../i18n";
import { installImmediateIntersectionObserver } from "../../test-utils/immediate-intersection";
import { _resetComposerMemory } from "../HarnessComposer";

const request = vi.hoisted(() => ({
	getAgentRateLimits: async () => null,
	getHarnessConversation: vi.fn(),
	sendHarnessMessage: vi.fn(),
	steerHarnessMessage: vi.fn(),
	listHarnessModels: async () => [{ provider: "fake", id: "fake", name: "Fake" }],
	listHarnessMcpServers: async () => ({ servers: [], baseEnv: [] }),
	listHarnessSkills: async () => ({ scope: "own:", skills: [] }),
	listExtensions: async () => ({ enabled: true, extensions: [] }),
	getHarnessUsage: async () => null,
	getHarnessAway: vi.fn(),
	seeHarnessAway: async () => ({ ok: true }),
	locateHarnessAway: vi.fn(),
}));
vi.mock("../../rpc", () => ({ api: { request }, isElectrobun: false }));
vi.mock("../../toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));
installImmediateIntersectionObserver();

const bad: HarnessAwayEntry = { id: "news-1", kind: "bad", at: "2027-01-02T12:00:00.000Z", text: "A task on a ready branch may finish without the unsaved work warning.", task: 3627 };
const old: HarnessAwayEntry = { id: "news-0", kind: "plan", at: "2027-01-02T09:00:00.000Z", text: "The dark theme moves to tomorrow.", seen: true };
const conversation = (runningRunId: string | null) => ({
	messages: [], truncated: false, sessionId: "s", runningRunId, runningMessage: null, runStarts: {}, runStats: {}, interrupted: false, newerVersion: false, queued: 0,
	queue: { items: [], together: true, held: false, waitsFor: null }, questions: { open: [], settled: [] }, approval: null, unsentTurn: null,
	away: { news: { unseen: [bad], unseenCount: 1, total: 2 }, decided: { unseen: [], unseenCount: 0, total: 0, undoAsked: 0 } },
	composer: { account: { id: "a", label: "Work", signedIn: true, status: "ready" }, choice: { accountId: "a", model: { provider: "fake", id: "fake" }, thinkingLevel: null }, coordinator: true },
});
const box = () => screen.getByTestId("harness-composer-input");
const quotes = () => screen.queryAllByTestId("harness-tray-news");

async function open(runningRunId: string | null) {
	request.getHarnessConversation.mockResolvedValue(conversation(runningRunId));
	render(<I18nProvider><HarnessConversationView projectId="p1" taskId="t1" navigate={vi.fn()} /></I18nProvider>);
	fireEvent.click(await screen.findByTestId("away-chip"));
}
const ask = (id: string) => {
	const row = screen.getAllByTestId("away-entry").find((each) => each.dataset.entryId === id)!;
	fireEvent.click(within(row).getByTestId("away-ask"));
};

beforeEach(() => {
	vi.clearAllMocks();
	_resetComposerMemory();
	request.getHarnessAway.mockResolvedValue({ entries: [bad, old] });
});

it("quotes the news into the draft, and only the user's own send takes it, once, to this chat", async () => {
	request.steerHarnessMessage.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ mode: "steered", id: "s1" });
	await open("run-1");
	fireEvent.change(box(), { target: { value: "How do I check I lost nothing?" } });
	ask("news-1");
	ask("news-1");
	expect(box()).toHaveValue("How do I check I lost nothing?");
	expect(box()).toHaveFocus();
	expect(quotes()).toHaveLength(1);
	expect(request.locateHarnessAway).not.toHaveBeenCalled();
	expect(request.steerHarnessMessage).not.toHaveBeenCalled();
	fireEvent.keyDown(box(), { key: "Enter" });
	// Refused: words and quote are both still there for another try.
	await waitFor(() => expect(screen.getByText(/offline/)).toBeInTheDocument());
	expect(box()).toHaveValue("How do I check I lost nothing?");
	expect(quotes()).toHaveLength(1);
	fireEvent.keyDown(box(), { key: "Enter" });
	await waitFor(() => expect(quotes()).toHaveLength(0));
	expect(request.steerHarnessMessage).toHaveBeenCalledTimes(2);
	const sent = request.steerHarnessMessage.mock.calls[1][0];
	expect(sent).toMatchObject({ projectId: "p1", taskId: "t1", text: "How do I check I lost nothing?" });
	expect(sent.pastes.map(parseNewsQuote)).toEqual([expect.objectContaining({ id: "news-1", kind: "bad", task: 3627, text: bad.text })]);
});

it("never sends a quote with no question, and an earlier entry can be asked about and taken back", async () => {
	await open(null);
	fireEvent.click(await screen.findByTestId("away-show-earlier"));
	ask("news-0");
	expect(quotes()).toHaveLength(1);
	fireEvent.keyDown(box(), { key: "Enter" });
	expect(request.sendHarnessMessage).not.toHaveBeenCalled();
	fireEvent.click(screen.getByTestId("harness-tray-news-remove"));
	expect(quotes()).toHaveLength(0);
});
