/**
 * Dev Server actions must correlate with their handlers, and report only real paints.
 *
 * The RPC layer and the sink are both mocked, so these prove what the component SENDS —
 * not delivery, not the backend, and not a bridge that stopped carrying traffic.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Task, Project } from "../../../../shared/types";
import { I18nProvider } from "../../../i18n";
import { api } from "../../../rpc";
import TaskDevServer, { _resetDevServerPollRegistry } from "../TaskDevServer";

vi.mock("../../../rpc", () => ({
	api: {
		request: {
			checkDevServer: vi.fn(),
			runDevServer: vi.fn(),
			stopDevServer: vi.fn(),
			// Polled on mount for every task, worktree or not — the config cascade
			// is resolved backend-side from the task id.
			getResolvedProject: vi.fn(() => Promise.resolve(PROJECT)),
			logRendererDiagnostic: vi.fn(),
		},
	},
	isElectrobun: false,
}));

const TASK = { id: "af011a56-da9a-4197-856e-d3da040f3293", projectId: "p1" } as unknown as Task;
const PROJECT = { id: "p1", name: "P", path: "/p", devScript: "bun run dev" } as unknown as Project;

beforeEach(() => {
	_resetDevServerPollRegistry();
	vi.mocked(api.request.checkDevServer).mockReset().mockResolvedValue({ running: false });
	vi.mocked(api.request.runDevServer).mockReset().mockResolvedValue({ running: true } as never);
	vi.mocked(api.request.stopDevServer).mockReset().mockResolvedValue({ running: false } as never);
	vi.mocked(api.request.logRendererDiagnostic).mockReset().mockResolvedValue(undefined as never);
});

function renderDevServer() {
	return render(
		<I18nProvider>
			<TaskDevServer task={TASK} project={PROJECT} isTaskActive />
		</I18nProvider>,
	);
}

describe("Dev Server action correlation", () => {
	it("sends an opId when starting, and passes the same id to the sink call", async () => {
		renderDevServer();
		const button = await waitFor(() => screen.getByLabelText(/Dev server stopped/i));
		await userEvent.click(button);

		await waitFor(() => expect(api.request.runDevServer).toHaveBeenCalledTimes(1));
		const [params] = vi.mocked(api.request.runDevServer).mock.calls[0]!;
		expect(params).toMatchObject({ taskId: TASK.id, projectId: PROJECT.id });
		expect(params.opId).toMatch(/^[0-9a-f]{8}$/);

		// The sink is mocked, so this proves the component ASKS for those lines with the
		// matching id — not that anything was written to a log.
		await waitFor(() => {
			const traced = vi
				.mocked(api.request.logRendererDiagnostic)
				.mock.calls.map(([p]) => p)
				.filter((p) => p.tag === "dev-server" && p.extra?.opId === params.opId);
			expect(traced.map((p) => p.message)).toEqual(
				expect.arrayContaining([
					"runDevServer gesture",
					"runDevServer sent",
					"runDevServer settled",
				]),
			);
		});
	});

	it("keeps one poll in flight per task across remounts, and goes quiet after unmount", async () => {
		vi.useFakeTimers();
		try {
			let rejectPoll: ((e: unknown) => void) | null = null;
			vi.mocked(api.request.checkDevServer).mockReturnValue(
				new Promise((_resolve, reject) => {
					rejectPoll = reject;
				}) as never,
			);
			const first = renderDevServer();
			await vi.advanceTimersByTimeAsync(30_000);
			expect(vi.mocked(api.request.checkDevServer).mock.calls).toHaveLength(1);

			// A remount (StrictMode does this too) must JOIN the outstanding request,
			// not start a second one against a bridge that has stopped answering.
			first.unmount();
			const second = renderDevServer();
			await vi.advanceTimersByTimeAsync(30_000);
			expect(vi.mocked(api.request.checkDevServer).mock.calls).toHaveLength(1);

			second.unmount();
			const before = vi.mocked(api.request.logRendererDiagnostic).mock.calls.length;
			// A LATE rejection for an unmounted view must emit nothing at all.
			rejectPoll!(new Error("bridge gone, long after unmount"));
			await vi.advanceTimersByTimeAsync(60_000);
			expect(vi.mocked(api.request.logRendererDiagnostic).mock.calls.length).toBe(before);
		} finally {
			vi.useRealTimers();
		}
	});
});
