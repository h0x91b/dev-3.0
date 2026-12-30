import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ExtensionInspection, ExtensionsOverview, InstalledExtension } from "../../../../shared/extensions";
import { api } from "../../../rpc";
import { openFolderPicker } from "../../../folder-picker";
import { isRemote } from "../../../utils/platform";
import { resetPluginsForTests } from "../../../plugins/runtime";
import ExtensionsSettingsSection from "../ExtensionsSettingsSection";
import { toast } from "../../../toast";
import { EXTENSION_CHANGED_ERROR } from "../../../../shared/extensions";

vi.mock("../../../rpc", () => ({
	api: {
		request: {
			listExtensions: vi.fn(),
			inspectExtension: vi.fn(),
			installExtension: vi.fn(),
			setExtensionsEnabled: vi.fn(),
			setExtensionEnabled: vi.fn(),
			setBuiltinBoardViewEnabled: vi.fn(),
			getExtensionSource: vi.fn().mockRejectedValue(new Error("not in tests")),
			getExtensionFailures: vi.fn(async () => ({})),
			reportExtensionFailure: vi.fn(async () => {}),
			reportExtensionLoaded: vi.fn(async () => {}),
		},
	},
}));
vi.mock("../../../folder-picker", () => ({ openFolderPicker: vi.fn() }));
vi.mock("../../../utils/platform", () => ({ isRemote: vi.fn(() => false) }));
vi.mock("../../../i18n", () => ({ useT: () => Object.assign((key: string) => key, { plural: (key: string, count: number) => `${key}:${count}` }) }));

const t = ((key: string) => key) as never;

const focusList: InstalledExtension = {
	id: "focus-list",
	status: "untrusted",
	manifest: {
		id: "focus-list", name: "Focus list", version: "1.0.0", publisher: "Someone", engines: { dev3: "^1.0.0" }, main: "index.js",
		contributes: { boardViews: [{ id: "focus", label: "Focus list" }] },
	},
};

function overview(patch: Partial<ExtensionsOverview> = {}): ExtensionsOverview {
	return { enabled: true, enabledSetting: true, lockedBy: null, apiVersion: "1.0.0", disabledBuiltins: [], extensions: [], ...patch };
}

beforeEach(() => {
	resetPluginsForTests();
	vi.mocked(isRemote).mockReturnValue(false);
	vi.mocked(api.request.listExtensions).mockResolvedValue(overview());
	for (const fn of [api.request.installExtension, api.request.setExtensionsEnabled, api.request.inspectExtension]) vi.mocked(fn).mockReset();
});

describe("ExtensionsSettingsSection", () => {
	it("installs a dropped zip only after the consent for it, and takes no drop while the dialog is open or in dev3 remote", async () => {
		const zip = new File(["zip"], "focus-list.zip");
		const drop = () => {
			const event = new Event("drop", { bubbles: true, cancelable: true });
			Object.assign(event, { dataTransfer: { types: ["Files"], items: [{ kind: "file", getAsFile: () => zip }] } });
			fireEvent(document.body, event);
			return event;
		};
		vi.mocked(api.request.inspectExtension).mockResolvedValue({ manifest: focusList.manifest!, sourcePath: "focus-list.zip", sourceKind: "droppedZip", compatible: true, alreadyTrusted: false, codeHash: "h" });
		vi.mocked(api.request.installExtension).mockResolvedValue({ ...focusList, status: "active" });
		const source = { droppedZip: { name: "focus-list.zip", base64: btoa("zip") } };

		render(<ExtensionsSettingsSection t={t} />);
		drop();
		await screen.findByTestId("extension-consent");
		drop();
		expect(api.request.inspectExtension).toHaveBeenCalledExactlyOnceWith(source);
		expect(api.request.installExtension).not.toHaveBeenCalled();
		fireEvent.click(screen.getByTestId("extension-consent-confirm"));
		await waitFor(() => expect(api.request.installExtension).toHaveBeenCalledWith({ ...source, consent: true, codeHash: "h" }));

		cleanup();
		vi.mocked(isRemote).mockReturnValue(true);
		render(<ExtensionsSettingsSection t={t} />);
		// Taken from the browser too: a dropped file would otherwise replace the page.
		expect(drop().defaultPrevented).toBe(true);
		expect(api.request.inspectExtension).toHaveBeenCalledTimes(1);
	});

	it("asks for consent with Cancel focused, and installs only after Trust and install", async () => {
		const inspection: ExtensionInspection = {
			manifest: focusList.manifest!, sourcePath: "/Users/me/ext/focus-list", sourceKind: "folder", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash",
		};
		vi.mocked(openFolderPicker).mockResolvedValue("/Users/me/ext/focus-list");
		vi.mocked(api.request.inspectExtension).mockResolvedValue(inspection);
		vi.mocked(api.request.installExtension).mockResolvedValue({ ...focusList, status: "active" });
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		const dialog = await screen.findByTestId("extension-consent");
		expect(within(dialog).getByTestId("extension-consent-cancel")).toHaveFocus();
		expect(within(dialog).getByText("/Users/me/ext/focus-list")).toHaveClass("streamer-private");
		expect(api.request.installExtension).not.toHaveBeenCalled();

		fireEvent.keyDown(dialog, { key: "Escape" });
		expect(screen.queryByTestId("extension-consent")).not.toBeInTheDocument();
		expect(api.request.installExtension).not.toHaveBeenCalled();

		fireEvent.click(screen.getByTestId("extensions-install"));
		fireEvent.click(await screen.findByTestId("extension-consent-confirm"));
		await waitFor(() => expect(api.request.installExtension).toHaveBeenCalledWith({ path: "/Users/me/ext/focus-list", consent: true, codeHash: "reviewed-hash" }));
	});

	it("spells out what an agent part can do before it is installed, and only then (API 1.4.0)", async () => {
		const withAgent = { ...focusList.manifest!, engines: { dev3: "^1.4.0" }, agent: "agent.js" as const };
		vi.mocked(openFolderPicker).mockResolvedValue("/x");
		vi.mocked(api.request.inspectExtension).mockResolvedValue({ manifest: withAgent, sourcePath: "/x", sourceKind: "folder", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash" });
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		const dialog = await screen.findByTestId("extension-consent");
		expect(within(dialog).getByTestId("extension-consent-agent")).toHaveTextContent("extensions.consent.agent");
		const risks = within(dialog).getByTestId("extension-consent-agent-risks");
		for (const key of ["agentRuns", "agentReads", "agentActs", "agentSteers"]) expect(risks).toHaveTextContent(`extensions.consent.${key}`);
		expect(within(dialog).getByTestId("extension-consent-cancel")).toHaveFocus();
		fireEvent.click(within(dialog).getByTestId("extension-consent-cancel"));
		cleanup();
		vi.mocked(api.request.inspectExtension).mockResolvedValue({ manifest: focusList.manifest!, sourcePath: "/x", sourceKind: "folder", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash" });
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		expect(await screen.findByTestId("extension-consent")).toBeInTheDocument();
		expect(screen.queryByTestId("extension-consent-agent-risks")).not.toBeInTheDocument();
	});

	it("says in the user's language that the folder changed while they reviewed it (2593 D1)", async () => {
		const error = vi.spyOn(toast, "error");
		vi.mocked(openFolderPicker).mockResolvedValue("/x");
		vi.mocked(api.request.inspectExtension).mockResolvedValue({ manifest: focusList.manifest!, sourcePath: "/x", sourceKind: "folder", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash" });
		vi.mocked(api.request.installExtension).mockRejectedValue(new Error(`The extension changed while you were reviewing it (${EXTENSION_CHANGED_ERROR})`));
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		fireEvent.click(within(await screen.findByTestId("extension-consent")).getByTestId("extension-consent-confirm"));
		await waitFor(() => expect(error).toHaveBeenCalledWith("extensions.changedWhileReviewing", { source: "settings" }));
		error.mockRestore();
	});

	it("skips consent for an update from a publisher already trusted", async () => {
		vi.mocked(openFolderPicker).mockResolvedValue("/x");
		vi.mocked(api.request.inspectExtension).mockResolvedValue({
			manifest: focusList.manifest!, sourcePath: "/x", sourceKind: "folder", compatible: true, alreadyTrusted: true, codeHash: "reviewed-hash",
		});
		vi.mocked(api.request.installExtension).mockResolvedValue({ ...focusList, status: "active" });
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		await waitFor(() => expect(api.request.installExtension).toHaveBeenCalledWith({ path: "/x", consent: false, codeHash: "reviewed-hash" }));
		expect(screen.queryByTestId("extension-consent")).not.toBeInTheDocument();
	});

	it("in a remote session, hides install and lets the kill switch go only towards off", async () => {
		vi.mocked(isRemote).mockReturnValue(true);
		vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [{ ...focusList, status: "active" }] }));
		const { unmount } = render(<ExtensionsSettingsSection t={t} />);
		await screen.findByTestId("extension-row-focus-list");
		expect(screen.queryByTestId("extensions-install")).not.toBeInTheDocument();
		expect(screen.getByText("extensions.remoteReadOnly")).toBeInTheDocument();
		const [killSwitch, ...rest] = screen.getAllByRole("switch");
		expect(killSwitch).toHaveAttribute("tabindex", "0");
		for (const other of rest) expect(other).toHaveAttribute("tabindex", "-1");
		fireEvent.click(killSwitch);
		await waitFor(() => expect(api.request.setExtensionsEnabled).toHaveBeenCalledWith({ enabled: false }));
		unmount();

		vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ enabled: false, enabledSetting: false }));
		render(<ExtensionsSettingsSection t={t} />);
		await screen.findByText("extensions.killSwitchRemoteOnlyOff");
		expect(screen.getAllByRole("switch")[0]).toHaveAttribute("tabindex", "-1");
	});
});
