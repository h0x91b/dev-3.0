import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentRateLimitsReport } from "../../../shared/rate-limits";
import type { AgentSessionStats } from "../../../shared/session-stats";
import { I18nProvider } from "../../i18n";
import { setSensitiveProjectIds } from "../../sensitive-projects";
import { setStreamerMode } from "../../streamer-mode";
import SessionsScreen from "../SessionsScreen";
import { NOW, session, warmFor } from "./session-test-fixtures";

vi.mock("../../rpc", () => ({
	api: {
		request: {
			getAgentRateLimits: vi.fn(),
			listAgentAccounts: vi.fn(async () => ({
				claude: {
					accounts: [{ id: "acc-1", kind: "claude", label: "work@example.com", identity: null, auth: "oauth", api: null, createdAt: 0 }],
					activeId: null,
					systemConfigDir: "/home/me/.claude",
					systemIdentity: { email: "me@example.com" },
				},
				codex: { accounts: [], activeId: null },
			})),
			listPinnedClaudeLogins: vi.fn(async () => []),
		},
	},
}));
vi.mock("../../hooks/useNarrowViewport", () => ({ useNarrowViewport: () => false }));

import { api } from "../../rpc";
const mockGet = api.request.getAgentRateLimits as unknown as ReturnType<typeof vi.fn>;

const SESSIONS: AgentSessionStats[] = [
	session("a", { taskTitle: "Alpha", taskSeq: 11, costUsd: 1.2, contextPercent: 30 }),
	session("b", { taskTitle: "Beta", taskSeq: 22, costUsd: 4.5, contextPercent: 91 }),
	session("c", { taskTitle: "Gamma", taskSeq: 33, costUsd: 0.3, awaitingUser: true, cache: warmFor(60_000) }),
	session("d", { taskTitle: "Delta", taskSeq: 44, costUsd: 9, projectId: "p2", projectName: "other" }),
];

async function renderScreen(props: Partial<Parameters<typeof SessionsScreen>[0]> = {}) {
	mockGet.mockResolvedValue({ snapshots: [], sessions: SESSIONS, generatedAt: NOW } satisfies AgentRateLimitsReport);
	const onOpenTask = vi.fn();
	render(
		<I18nProvider>
			<SessionsScreen projectId="p1" projectName="dev-3.0" onOpenTask={onOpenTask} {...props} />
		</I18nProvider>,
	);
	await act(async () => {});
	return { onOpenTask };
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
	setStreamerMode(false);
	setSensitiveProjectIds([], true);
});

describe("SessionsScreen", () => {
	it("masks a sensitive project's titles and name in streamer mode", async () => {
		setStreamerMode(true);
		setSensitiveProjectIds(["p2"], true);
		await renderScreen({ projectId: null, projectName: null });
		const secret = screen.getByText("Delta");
		expect(secret.className).toContain("streamer-private");
		expect(secret.closest("button")?.getAttribute("title")).toBeNull();
		const projectCell = screen.getByText("other");
		expect(projectCell.className).toContain("streamer-private");
		expect(projectCell.getAttribute("title")).toBeNull();
		expect(screen.getByText("Alpha").className).not.toContain("streamer-private");
		expect(screen.getAllByText("dev-3.0")[0].className).not.toContain("streamer-private");
	});

	it("blurs every login email in streamer mode, the account picker included", async () => {
		setStreamerMode(true);
		mockGet.mockResolvedValue({
			snapshots: [],
			sessions: [session("a", { taskTitle: "Alpha", taskSeq: 11 }), session("b", { taskTitle: "Beta", taskSeq: 22, accountId: "acc-1" })],
			generatedAt: NOW,
		} satisfies AgentRateLimitsReport);
		render(
			<I18nProvider>
				<SessionsScreen projectId={null} projectName={null} onOpenTask={() => {}} />
			</I18nProvider>,
		);
		await act(async () => {});
		const cell = within(screen.getByRole("table")).getByText("work@example.com");
		expect(cell.className).toContain("streamer-private");
		expect(cell.getAttribute("title")).toBeNull();
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		await user.click(screen.getByRole("combobox", { name: "Accounts" }));
		const option = within(screen.getByRole("option", { name: "Claude · work@example.com" })).getByText("work@example.com");
		expect(option.className).toContain("streamer-private");
	});
});
