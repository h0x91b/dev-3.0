import { describe, it, expect, vi, beforeEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ExtensionInspection, ExtensionsOverview, InstalledExtension } from "../../../../shared/extensions";
import { EXTENSION_AUTHOR_GUIDE_URL } from "../../../../shared/extensions";
import { api } from "../../../rpc";
import { openFolderPicker } from "../../../folder-picker";
import { isRemote } from "../../../utils/platform";
import { act } from "@testing-library/react";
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
	it("puts the kill switch first, lists Kanban as always on, and offers Install from folder", async () => {
		render(<ExtensionsSettingsSection t={t} />);
		const switches = await screen.findAllByRole("switch");
		expect(switches[0]).toHaveAccessibleName("extensions.killSwitch");
		const builtins = screen.getByTestId("builtin-board-views");
		expect(within(builtins).getByText("extensions.alwaysOn")).toBeInTheDocument();
		const rowSwitches = within(builtins).getAllByRole("switch");
		expect(rowSwitches).toHaveLength(3); // Table, Tree, Attention; Kanban has none
		// The row already names the view, so no On/Off text, but each switch keeps a name and state.
		expect(within(builtins).queryByText("settings.on")).not.toBeInTheDocument();
		for (const sw of rowSwitches) {
			expect(sw.getAttribute("aria-label")).toBeTruthy();
			expect(sw).toHaveAttribute("aria-checked", "true");
		}
		expect(screen.getByTestId("extensions-install")).toBeInTheDocument();
	});

	// Authors without a dev3 clone land here first; the guide tells them where the agent skill comes from.
	it("links to the extension author guide, in a remote session too", async () => {
		vi.mocked(isRemote).mockReturnValue(true);
		render(<ExtensionsSettingsSection t={t} />);
		const hint = await screen.findByTestId("extensions-write-own");
		expect(hint).toHaveTextContent("extensions.writeOwn");
		const link = within(hint).getByRole("link", { name: "extensions.guide" });
		expect(link).toHaveAttribute("href", EXTENSION_AUTHOR_GUIDE_URL);
		expect(link).toHaveAttribute("target", "_blank");
	});

	it("asks for consent with Cancel focused, and installs only after Trust and install", async () => {
		const inspection: ExtensionInspection = {
			manifest: focusList.manifest!, sourcePath: "/Users/me/ext/focus-list", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash",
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
		vi.mocked(api.request.inspectExtension).mockResolvedValue({ manifest: withAgent, sourcePath: "/x", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash" });
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		const dialog = await screen.findByTestId("extension-consent");
		expect(within(dialog).getByTestId("extension-consent-agent")).toHaveTextContent("extensions.consent.agent");
		const risks = within(dialog).getByTestId("extension-consent-agent-risks");
		for (const key of ["agentRuns", "agentReads", "agentActs", "agentSteers"]) expect(risks).toHaveTextContent(`extensions.consent.${key}`);
		expect(within(dialog).getByTestId("extension-consent-cancel")).toHaveFocus();
		fireEvent.click(within(dialog).getByTestId("extension-consent-cancel"));
		cleanup();
		vi.mocked(api.request.inspectExtension).mockResolvedValue({ manifest: focusList.manifest!, sourcePath: "/x", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash" });
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		expect(await screen.findByTestId("extension-consent")).toBeInTheDocument();
		expect(screen.queryByTestId("extension-consent-agent-risks")).not.toBeInTheDocument();
	});

	it("does not list the UI bundle's powers for an agent-only extension, and words the agent's on their own (2593 N3)", async () => {
		const agentOnly = { ...focusList.manifest!, engines: { dev3: "^1.4.0" }, agent: "agent.js" as const, main: undefined, contributes: { boardViews: [] } };
		vi.mocked(openFolderPicker).mockResolvedValue("/x");
		vi.mocked(api.request.inspectExtension).mockResolvedValue({ manifest: agentOnly, sourcePath: "/x", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash" });
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		const dialog = await screen.findByTestId("extension-consent");
		expect(within(dialog).queryByTestId("extension-consent-ui-risks")).not.toBeInTheDocument();
		expect(within(dialog).getByTestId("extension-consent-agent-risks")).toHaveTextContent("extensions.consent.agentOnlyTitle");
	});

	it("says in the user's language that the folder changed while they reviewed it (2593 D1)", async () => {
		const error = vi.spyOn(toast, "error");
		vi.mocked(openFolderPicker).mockResolvedValue("/x");
		vi.mocked(api.request.inspectExtension).mockResolvedValue({ manifest: focusList.manifest!, sourcePath: "/x", compatible: true, alreadyTrusted: false, codeHash: "reviewed-hash" });
		vi.mocked(api.request.installExtension).mockRejectedValue(new Error(`The extension changed while you were reviewing it (${EXTENSION_CHANGED_ERROR})`));
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		fireEvent.click(within(await screen.findByTestId("extension-consent")).getByTestId("extension-consent-confirm"));
		await waitFor(() => expect(error).toHaveBeenCalledWith("extensions.changedWhileReviewing", { source: "settings" }));
		error.mockRestore();
	});

	it("names an agent part in the extension's row", async () => {
		const withAgent = { ...focusList, status: "active" as const, manifest: { ...focusList.manifest!, agent: "agent.js" as const } };
		vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [withAgent] }));
		render(<ExtensionsSettingsSection t={t} />);
		expect(await screen.findByText(/extensions\.agentPart/)).toBeInTheDocument();
	});

	it("skips consent for an update from a publisher already trusted", async () => {
		vi.mocked(openFolderPicker).mockResolvedValue("/x");
		vi.mocked(api.request.inspectExtension).mockResolvedValue({
			manifest: focusList.manifest!, sourcePath: "/x", compatible: true, alreadyTrusted: true, codeHash: "reviewed-hash",
		});
		vi.mocked(api.request.installExtension).mockResolvedValue({ ...focusList, status: "active" });
		render(<ExtensionsSettingsSection t={t} />);
		fireEvent.click(await screen.findByTestId("extensions-install"));
		await waitFor(() => expect(api.request.installExtension).toHaveBeenCalledWith({ path: "/x", consent: false, codeHash: "reviewed-hash" }));
		expect(screen.queryByTestId("extension-consent")).not.toBeInTheDocument();
	});

	it("shows an untrusted, hand-copied extension with a status chip and a way to review it", async () => {
		vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [focusList] }));
		render(<ExtensionsSettingsSection t={t} />);
		const row = await screen.findByTestId("extension-row-focus-list");
		expect(within(row).getByTestId("extension-status")).toHaveTextContent("extensions.status.untrusted");
		fireEvent.click(within(row).getByText("extensions.trust"));
		expect(await screen.findByText("extensions.consent.confirmTrust")).toBeInTheDocument();
	});

	it("summarises a commands-only extension (API 1.2.0) on its row and in the consent", async () => {
		const plural = Object.assign((key: string) => key, { plural: (key: string, count: number) => `${key}:${count}` }) as never;
		const commandsOnly: InstalledExtension = {
			...focusList,
			manifest: { ...focusList.manifest!, contributes: { boardViews: [], commands: [{ id: "a" }, { id: "b" }] } },
		};
		vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [commandsOnly] }));
		render(<ExtensionsSettingsSection t={plural} />);
		const row = await screen.findByTestId("extension-row-focus-list");
		expect(row).toHaveTextContent("extensions.commands:2");
		expect(row).not.toHaveTextContent("extensions.views");
		fireEvent.click(within(row).getByText("extensions.trust"));
		expect(await screen.findByText("extensions.consent.commands:2")).toBeInTheDocument();
		expect(screen.queryByText("extensions.consent.views")).not.toBeInTheDocument();
	});

	it.each([
		["never-trusted", "extensions.trustReason.neverTrusted"],
		["unverified", "extensions.trustReason.unverified"],
		["changed", "extensions.trustReason.changed"],
	] as const)("says why an extension is not trusted: %s", async (trustReason, key) => {
		vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [{ ...focusList, trustReason }] }));
		render(<ExtensionsSettingsSection t={t} />);
		const row = await screen.findByTestId("extension-row-focus-list");
		expect(within(row).getByText(key)).toBeInTheDocument();
		for (const other of ["neverTrusted", "unverified", "changed"].map((k) => `extensions.trustReason.${k}`).filter((k) => k !== key)) {
			expect(within(row).queryByText(other)).not.toBeInTheDocument();
		}
	});

	it("tells a switched-off untrusted extension that it stays off after review", async () => {
		vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [
			{ ...focusList, trustReason: "unverified", disabled: true },
		] }));
		render(<ExtensionsSettingsSection t={t} />);
		const row = await screen.findByTestId("extension-row-focus-list");
		expect(within(row).getByText("extensions.trustReason.unverified extensions.untrustedStaysOff")).toBeInTheDocument();
		fireEvent.click(within(row).getByText("extensions.trust"));
		expect(await screen.findByText("extensions.consent.confirmTrustKeepOff")).toBeInTheDocument();
		expect(screen.queryByText("extensions.consent.confirmTrust")).not.toBeInTheDocument();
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

	it("says when DEV3_EXTENSIONS=off locks the switch", async () => {
		vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ enabled: false, lockedBy: "env" }));
		render(<ExtensionsSettingsSection t={t} />);
		expect(await screen.findByText("extensions.killSwitchLockedEnv")).toBeInTheDocument();
		expect(screen.getAllByRole("switch")[0]).toHaveAttribute("tabindex", "-1");
	});

	describe("failure reasons", () => {
		const active: InstalledExtension = { ...focusList, status: "active" };
		const crash = {
			extensionId: "focus-list", kind: "render" as const, message: "boom", slot: "boardViews", itemId: "focus-list:focus",
			at: "2026-12-09T10:00:00.000Z", lastAt: "2026-12-09T10:00:00.000Z", count: 1,
		};

		it("shows the host's current failure on the row, with the slot and item that failed", async () => {
			vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [active] }));
			vi.mocked(api.request.getExtensionFailures).mockResolvedValue({ "focus-list": { extensionId: "focus-list", current: crash, history: [crash] } });
			render(<ExtensionsSettingsSection t={t} />);
			const line = await screen.findByTestId("extension-failure");
			expect(line).toHaveTextContent("extensions.failureKind.render (boardViews · focus-list:focus): boom");
		});

		it("follows a failure bun pushes from another window", async () => {
			vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [active] }));
			vi.mocked(api.request.getExtensionFailures).mockResolvedValue({});
			render(<ExtensionsSettingsSection t={t} />);
			await screen.findByTestId("extension-row-focus-list");
			await waitFor(() => expect(api.request.getExtensionFailures).toHaveBeenCalled());
			act(() => {
				window.dispatchEvent(new CustomEvent("rpc:extensionFailuresChanged", { detail: { extensionId: "focus-list", record: { extensionId: "focus-list", current: crash, history: [crash] } } }));
			});
			expect(await screen.findByTestId("extension-failure")).toHaveTextContent("boom");
		});

		it("shows no failure for an extension that is switched off", async () => {
			vi.mocked(api.request.listExtensions).mockResolvedValue(overview({ extensions: [{ ...focusList, status: "disabled" }] }));
			vi.mocked(api.request.getExtensionFailures).mockResolvedValue({ "focus-list": { extensionId: "focus-list", current: crash, history: [crash] } });
			render(<ExtensionsSettingsSection t={t} />);
			await screen.findByTestId("extension-row-focus-list");
			await waitFor(() => expect(api.request.getExtensionFailures).toHaveBeenCalled());
			expect(screen.queryByTestId("extension-failure")).not.toBeInTheDocument();
		});
	});
});
