import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import MemoryHeadroomIndicator from "../MemoryHeadroomIndicator";
import type { SystemMemorySnapshot } from "../../../shared/types";

vi.mock("../../rpc", () => ({
	api: { request: { getSystemMemory: vi.fn(), scanWorktreeOrphans: vi.fn(), killWorktreeOrphans: vi.fn() } },
}));

vi.mock("../../confirm", () => ({ confirm: vi.fn() }));
vi.mock("../../toast", () => ({
	toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { confirm } from "../../confirm";
import { api } from "../../rpc";

const mockedConfirm = confirm as unknown as ReturnType<typeof vi.fn>;
const mockedGet = api.request.getSystemMemory as ReturnType<typeof vi.fn>;
const mockedScan = api.request.scanWorktreeOrphans as ReturnType<typeof vi.fn>;
const mockedKill = api.request.killWorktreeOrphans as ReturnType<typeof vi.fn>;

const GIB = 1024 ** 3;

function snapshot(overrides?: Partial<SystemMemorySnapshot>): SystemMemorySnapshot {
	return {
		headroom: 12 * GIB,
		used: 52 * GIB,
		total: 64 * GIB,
		cached: 8 * GIB,
		// The header pill only renders while the OS reports pressure, so the shared
		// fixture is a machine under warning — the tests that need a calm machine
		// (and the menu row) pass `normal` explicitly.
		pressure: "warn",
		pressureEstimated: false,
		swapUsed: 0,
		swapTotal: 2 * GIB,
		swapping: false,
		topConsumers: [
			{ name: "Docker", rss: 12 * GIB, processCount: 1, path: "/usr/local/bin/dockerd", cmdline: "/usr/local/bin/dockerd --host=fd://" },
			{ name: "Google Chrome", rss: 9 * GIB, processCount: 80, path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", cmdline: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
		],
		appRss: 300 * 1024 * 1024,
		engineRss: null,
		unknownRss: 0,
		unknownNames: [],
		activeTaskCount: 14,
		tasksRssApprox: 31 * GIB,
		topTasks: [
			{ shortId: "abc12345", taskId: "abc12345-full-id", title: "Fix the parser", projectId: "p1", rss: 4 * GIB },
			{ shortId: "def67890", taskId: null, title: "", projectId: "", rss: 3 * GIB },
		],
		medianTaskRss: 2 * GIB,
		...overrides,
	};
}

/** Stub innerWidth + matchMedia so useNarrowViewport resolves deterministically. */
function mockViewport(width: number) {
	Object.defineProperty(window, "innerWidth", { writable: true, configurable: true, value: width });
	Object.defineProperty(window, "matchMedia", {
		writable: true,
		configurable: true,
		value: vi.fn((query: string) => {
			const m = query.match(/max-width:\s*(\d+)/);
			return {
				matches: m ? width <= Number(m[1]) : false,
				media: query,
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				addListener: vi.fn(),
				removeListener: vi.fn(),
				dispatchEvent: vi.fn(),
			};
		}),
	});
}

function renderIndicator(navigate = vi.fn(), variant: "bar" | "menu" = "bar") {
	const result = render(
		<I18nProvider>
			<MemoryHeadroomIndicator navigate={navigate} variant={variant} />
		</I18nProvider>,
	);
	return { ...result, navigate };
}

function pill() {
	return screen.getByTestId("memory-headroom-indicator");
}

beforeEach(() => {
	mockedGet.mockReset();
	mockedGet.mockResolvedValue(snapshot());
	// Nothing leaked is the default: the leftovers section must be absent unless a
	// test says otherwise.
	mockedScan.mockReset();
	mockedScan.mockResolvedValue([]);
	mockedKill.mockReset();
	mockedKill.mockResolvedValue({ killed: 0, leftovers: 0 });
	mockedConfirm.mockReset();
	mockedConfirm.mockResolvedValue(true);
	mockViewport(1920);
});

describe("MemoryHeadroomIndicator — the breakdown", () => {
	it("masks process and task names for streamer mode", async () => {
		const user = userEvent.setup();
		renderIndicator();
		await waitFor(() => expect(pill()).toBeInTheDocument());
		await user.click(pill());

		const popover = await screen.findByTestId("memory-breakdown-popover");
		const masked = popover.querySelectorAll(".streamer-private");
		const maskedText = [...masked].map((el) => el.textContent ?? "").join(" ");

		expect(maskedText).toContain("Docker");
		expect(maskedText).toContain("Fix the parser");
		// The executable path leaks the home directory, so it is masked too.
		expect(maskedText).toContain("/usr/local/bin/dockerd");
	});
});

describe("MemoryHeadroomIndicator — leftover processes", () => {
	const LEFTOVERS = [
		{
			shortId: "aaaa1111",
			taskId: "aaaa1111-full",
			title: "Fix the toast dismiss button",
			projectId: "p1",
			command: "node dist/daemon.js",
			pids: [101, 102],
			processCount: 2,
			rss: 6 * GIB,
		},
		{
			shortId: "bbbb2222",
			taskId: null,
			title: "",
			projectId: "",
			command: "node dist/daemon.js",
			pids: [201],
			processCount: 1,
			rss: 1 * GIB,
		},
	];

	it("kills exactly the PIDs it listed, after a confirmation", async () => {
		mockedScan.mockResolvedValue(LEFTOVERS);
		mockedKill.mockResolvedValue({ killed: 3, leftovers: 0 });
		const user = userEvent.setup();
		renderIndicator();
		await waitFor(() => expect(pill()).toBeInTheDocument());
		await user.click(pill());
		await screen.findByTestId("memory-leftovers");

		await user.click(screen.getByTestId("memory-leftovers-kill-all"));

		// The popover closes before the dialog: a confirm under a hover-dismissed
		// popover reads as a dialog with no context.
		expect(screen.queryByTestId("memory-breakdown-popover")).toBeNull();
		await waitFor(() => expect(mockedConfirm).toHaveBeenCalled());
		expect(mockedConfirm.mock.calls[0][0]).toMatchObject({ danger: true });
		await waitFor(() => expect(mockedKill).toHaveBeenCalledWith({ pids: [101, 102, 201] }));
	});

	it("kills nothing when the confirmation is declined", async () => {
		mockedScan.mockResolvedValue(LEFTOVERS);
		mockedConfirm.mockResolvedValue(false);
		const user = userEvent.setup();
		renderIndicator();
		await waitFor(() => expect(pill()).toBeInTheDocument());
		await user.click(pill());
		await screen.findByTestId("memory-leftovers");

		await user.click(screen.getByTestId("memory-leftovers-kill-all"));

		await waitFor(() => expect(mockedConfirm).toHaveBeenCalled());
		expect(mockedKill).not.toHaveBeenCalled();
	});

	it("kills one task's leftovers straight from its row, without a dialog", async () => {
		mockedScan.mockResolvedValue(LEFTOVERS);
		mockedKill.mockResolvedValue({ killed: 2, leftovers: 0 });
		const user = userEvent.setup();
		renderIndicator();
		await waitFor(() => expect(pill()).toBeInTheDocument());
		await user.click(pill());
		await screen.findByTestId("memory-leftovers");

		await user.click(screen.getByTestId("memory-leftovers-kill-aaaa1111"));

		// One named task with its count on screen — the row vanishing is the receipt.
		await waitFor(() => expect(mockedKill).toHaveBeenCalledWith({ pids: [101, 102] }));
		expect(mockedConfirm).not.toHaveBeenCalled();
		await waitFor(() => expect(screen.queryByTestId("memory-leftovers-kill-aaaa1111")).toBeNull());
		// The other task survives, and the totals follow it down.
		expect(screen.getByTestId("memory-leftovers")).toHaveTextContent("1 process still running");
	});
});
