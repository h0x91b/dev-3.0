import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtensionsOverview, InstalledExtension } from "../../../shared/extensions";
import { toast } from "../../toast";
import { isRemote } from "../../utils/platform";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";
import { resetTrustNoticeForTests, showExtensionTrustNotice } from "../trust-notice";

vi.mock("../../toast", () => ({ toast: { warning: vi.fn() } }));
vi.mock("../../utils/platform", () => ({ isRemote: vi.fn(() => false) }));

const t = Object.assign((key: string) => key, {
	plural: (key: string, count: number, vars?: Record<string, string | number>) => `${key}:${count}:${vars?.names}`,
}) as never;

function ext(id: string, name: string, patch: Partial<InstalledExtension>): InstalledExtension {
	return {
		id,
		status: "untrusted",
		codeHash: "h1",
		manifest: {
			id, name, version: "1.0.0", publisher: "Someone", engines: { dev3: "^1.0.0" }, main: "index.js",
			contributes: { boardViews: [{ id: "v", label: "V" }] },
		},
		...patch,
	};
}

function overview(extensions: InstalledExtension[]): ExtensionsOverview {
	return { enabled: true, enabledSetting: true, lockedBy: null, apiVersion: "1.1.0", disabledBuiltins: [], extensions };
}

beforeEach(() => {
	vi.mocked(toast.warning).mockReset();
	vi.mocked(isRemote).mockReturnValue(false);
	resetTrustNoticeForTests();
});

describe("showExtensionTrustNotice", () => {
	it("names every extension that lost trust, once, and links to Settings → Extensions", () => {
		const board = overview([
			ext("focus", "Focus", { trustReason: "unverified" }),
			ext("swim", "Swimlanes", { trustReason: "changed" }),
			ext("hand", "Hand copied", { trustReason: "never-trusted" }),
			ext("ok", "Fine", { status: "active" }),
		]);
		showExtensionTrustNotice(board, t);
		expect(toast.warning).toHaveBeenCalledTimes(1);
		const [message, opts] = vi.mocked(toast.warning).mock.calls[0];
		expect(message).toBe("extensions.trustNotice:2:Focus, Swimlanes");

		const opened = vi.fn();
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
		opts?.actions?.[0].onClick();
		window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, opened);
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("extensions");

		showExtensionTrustNotice(board, t);
		expect(toast.warning).toHaveBeenCalledTimes(1);
	});

	it("tells again when the code changes once more", () => {
		showExtensionTrustNotice(overview([ext("swim", "Swimlanes", { trustReason: "changed", codeHash: "h1" })]), t);
		showExtensionTrustNotice(overview([ext("swim", "Swimlanes", { trustReason: "changed", codeHash: "h2" })]), t);
		expect(toast.warning).toHaveBeenCalledTimes(2);
	});

	it("leaves out an extension the user had switched off: review does not turn it on", () => {
		showExtensionTrustNotice(overview([
			ext("off", "Switched off", { trustReason: "unverified", disabled: true }),
			ext("focus", "Focus", { trustReason: "unverified" }),
		]), t);
		expect(toast.warning).toHaveBeenCalledTimes(1);
		expect(String(vi.mocked(toast.warning).mock.calls[0][0])).not.toContain("Switched off");
	});

	it("says nothing for a folder dev3 never trusted, nor in a remote session", () => {
		showExtensionTrustNotice(overview([ext("hand", "Hand copied", { trustReason: "never-trusted" })]), t);
		vi.mocked(isRemote).mockReturnValue(true);
		showExtensionTrustNotice(overview([ext("focus", "Focus", { trustReason: "unverified" })]), t);
		expect(toast.warning).not.toHaveBeenCalled();
	});
});
