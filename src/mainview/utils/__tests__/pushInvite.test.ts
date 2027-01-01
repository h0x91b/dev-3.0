/** The invite fails silently when unavailable and only navigates to Settings. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { OPEN_SETTINGS_SECTION_EVENT } from "../../state";

const readiness = { ready: true as boolean, reason: undefined as string | undefined };
const isSubscribed = vi.fn(async () => false);
const subscribeCalls: number[] = [];

vi.mock("../webPush", () => ({
	pushReadiness: () => (readiness.ready ? { ready: true } : { ready: false, reason: readiness.reason }),
	isSubscribed,
	subscribeToPush: async () => {
		subscribeCalls.push(1);
		return "https://web.push.apple.com/x";
	},
}));

const shown: { msg: string; onClick?: () => void; source?: string }[] = [];
vi.mock("../../toast", () => ({
	toast: {
		info: (msg: string, opts?: { onClick?: () => void; source?: string }) =>
			shown.push({ msg, onClick: opts?.onClick, source: opts?.source }),
		success: (msg: string) => shown.push({ msg }),
		error: (msg: string) => shown.push({ msg }),
	},
}));

const { maybeInvitePushEnrollment } = await import("../pushInvite");
const t = ((key: string) => key) as never;
const messages = () => shown.map((entry) => entry.msg);

beforeEach(() => {
	shown.length = 0;
	subscribeCalls.length = 0;
	readiness.ready = true;
	localStorage.clear();
	(globalThis as { Notification?: unknown }).Notification = { permission: "default" };
});

describe("when it offers", () => {
	it("only points at Settings — it never runs the setup itself", async () => {
		const seen: unknown[] = [];
		const onOpen = (event: Event) => seen.push((event as CustomEvent).detail);
		window.addEventListener(OPEN_SETTINGS_SECTION_EVENT, onOpen);
		await maybeInvitePushEnrollment(t);
		shown[0]?.onClick?.();
		window.removeEventListener(OPEN_SETTINGS_SECTION_EVENT, onOpen);

		expect(seen).toEqual([{ section: "notifications", anchor: "push-notifications" }]);
		expect(shown[0]?.source).toBe("settings");
		expect(subscribeCalls).toEqual([]);
	});
});

describe("when it stays silent", () => {
	it("skips the invite without losing the next chance when the document is inactive", async () => {
		isSubscribed.mockRejectedValueOnce(new DOMException("Document inactive", "InvalidStateError"));
		await maybeInvitePushEnrollment(t);
		expect(shown).toHaveLength(0);

		await maybeInvitePushEnrollment(t);
		expect(shown).toHaveLength(1);
	});

	it("never asks twice, even if the user ignored it", async () => {
		await maybeInvitePushEnrollment(t);
		shown.length = 0;
		await maybeInvitePushEnrollment(t);
		expect(messages()).toEqual([]);
	});

	it("respects a browser-level denial instead of re-asking", async () => {
		(globalThis as { Notification?: unknown }).Notification = { permission: "denied" };
		await maybeInvitePushEnrollment(t);
		expect(messages()).toEqual([]);
	});
});
