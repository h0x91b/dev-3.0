import { render, screen, waitFor } from "@testing-library/react";
import type { TaskConversationView } from "../../shared/task-conversation-model";
import { I18nProvider } from "../i18n";
import TrafficConversation from "../components/agent-traffic/TrafficConversation";

/**
 * The Conversation tab of the traffic inspector. The three things it must never
 * get wrong: an unreadable task says so instead of looking silent, an archived
 * copy is labelled as one, and a long history never claims to be the whole thing.
 */

const view: { value: TaskConversationView } = {
	value: { sessions: [], sessionKey: null, turns: [], totalTurns: 0, firstIndex: 0 },
};
const readTaskConversation = vi.fn(() => Promise.resolve(view.value));

vi.mock("../rpc", () => ({
	api: { request: { readTaskConversation: (...args: unknown[]) => readTaskConversation(...(args as [])) } },
}));

function session(overrides: Partial<TaskConversationView["sessions"][number]> = {}) {
	return {
		key: "claude:s1",
		source: "claude" as const,
		sessionId: "s1",
		lastActivityAt: null,
		bytes: 1024,
		origin: "live" as const,
		...overrides,
	};
}

function panel(taskId: string | null) {
	return (
		<I18nProvider>
			<TrafficConversation projectId="p1" taskId={taskId} format={(iso) => iso} />
		</I18nProvider>
	);
}

function show() {
	render(panel("t1"));
}

function oneTurn(text: string): TaskConversationView {
	return {
		sessions: [session()],
		sessionKey: "claude:s1",
		totalTurns: 1,
		firstIndex: 0,
		turns: [{ index: 0, startedAt: null, userText: text, clippedChars: 0, actions: 0, tools: [] }],
	};
}

beforeEach(() => {
	readTaskConversation.mockClear();
	view.value = { sessions: [], sessionKey: null, turns: [], totalTurns: 0, firstIndex: 0 };
});

describe("TrafficConversation", () => {
	it("renders both speakers and the tool calls between them", async () => {
		view.value = {
			sessions: [session()],
			sessionKey: "claude:s1",
			totalTurns: 2,
			firstIndex: 0,
			turns: [
				{ index: 0, startedAt: null, userText: "fix the parser", assistantText: "fixed", clippedChars: 0, actions: 3, tools: ["Bash", "Edit"] },
			],
		};
		show();
		expect(await screen.findByText("fix the parser")).toBeInTheDocument();
		expect(screen.getByText("fixed")).toBeInTheDocument();
		expect(screen.getByText(/3 tool calls · Bash, Edit/)).toBeInTheDocument();
	});

	it("drops a response for a task the user has already left", async () => {
		let land: (view: TaskConversationView) => void = () => {};
		readTaskConversation.mockImplementationOnce(
			() => new Promise<TaskConversationView>((resolve) => { land = resolve; }),
		);

		const { rerender } = render(panel("t1"));
		await waitFor(() => expect(readTaskConversation).toHaveBeenCalledTimes(1));

		view.value = oneTurn("second task");
		rerender(panel("t2"));
		await waitFor(() => expect(screen.getByText("second task")).toBeInTheDocument());
		land(oneTurn("first task"));

		await waitFor(() => expect(screen.getByText("second task")).toBeInTheDocument());
		expect(screen.queryByText("first task")).not.toBeInTheDocument();
	});
});
