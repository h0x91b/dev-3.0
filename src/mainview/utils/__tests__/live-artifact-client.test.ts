import { describe, expect, it } from "vitest";
import { installArtifactChannel } from "../artifactChannel";
import {
	installLiveClient,
	LIVE_CLIENT_GESTURE_MS,
	LIVE_CLIENT_TIMEOUT_MS,
	liveArtifactClientScript,
} from "../../../shared/live-artifact-client";

interface Posted { type: string; id: number; op: string; args: Record<string, unknown> }

/** A framed document: the REAL channel, a parent that records what the client posts. */
function framedWindow() {
	const listeners = new Map<string, Array<(event: unknown) => void>>();
	const posted: Posted[] = [];
	const win = {
		addEventListener(type: string, listener: (event: unknown) => void) {
			listeners.set(type, [...(listeners.get(type) ?? []), listener]);
		},
		fire(type: string, event: unknown) {
			for (const listener of listeners.get(type) ?? []) listener(event);
		},
		reply(id: number, payload: Record<string, unknown>) {
			win.fire("message", { data: { type: "dev3-live-result", id, ...payload } });
		},
		parent: { postMessage: (message: Posted) => posted.push(message) },
		console,
	} as Record<string, unknown> & { fire(type: string, event: unknown): void; reply(id: number, payload: Record<string, unknown>): void };
	installArtifactChannel(win as never);
	return { win, posted };
}

const config = { transport: "frame" as const, pageRev: 3, gestureMs: LIVE_CLIENT_GESTURE_MS, timeoutMs: LIVE_CLIENT_TIMEOUT_MS };
const snapshot = { schema: 1, rev: 2, collections: { cards: { c1: { id: "c1", data: { title: "one" }, rev: 2, updatedAt: 1, updatedBy: "agent" } } }, events: [], nextEventId: 1 };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Live = any;

async function readyFramed() {
	const { win, posted } = framedWindow();
	installLiveClient(win, config);
	const live: Live = (win.dev3 as { live: Live }).live;
	expect(posted[0]).toMatchObject({ type: "dev3-live-request", op: "state" });
	win.reply(posted[0].id, { ok: true, result: structuredClone(snapshot) });
	await live.ready;
	return { win, posted, live };
}

describe("live client — frame transport", () => {
	it("loads the store through the viewer and reads synchronously after", async () => {
		const { live } = await readyFramed();
		expect(live.get("cards", "c1")).toEqual({ title: "one" });
		expect(live.list("cards")).toHaveLength(1);
		expect(live.rev).toBe(2);
	});

	it("writes through the viewer and folds the answer into the local copy", async () => {
		const { win, posted, live } = await readyFramed();
		const pending = live.patch("cards", "c1", { answer: "approve" }, { ifRev: 2 });
		const request = posted[posted.length - 1];
		expect(request).toMatchObject({ op: "patch", args: { collection: "cards", id: "c1", patch: { answer: "approve" }, ifRev: 2 } });
		win.reply(request.id, { ok: true, result: { rev: 5, kind: "patch", collection: "cards", docId: "c1", doc: { id: "c1", data: { title: "one", answer: "approve" }, rev: 5 }, by: "user" } });
		await pending;
		expect(live.get("cards", "c1")).toEqual({ title: "one", answer: "approve" });
	});

	it("wakes the agent only straight after a real click", async () => {
		const { win, posted, live } = await readyFramed();
		await expect(live.send("hi")).rejects.toMatchObject({ reason: "no-gesture" });
		win.fire("pointerdown", { isTrusted: false });
		await expect(live.send("hi")).rejects.toMatchObject({ reason: "no-gesture" });
		win.fire("pointerdown", { isTrusted: true });
		const pending = live.send("hi");
		expect(posted[posted.length - 1]).toMatchObject({ op: "send", args: { text: "hi" } });
		win.reply(posted[posted.length - 1].id, { ok: true, result: { sent: true } });
		await expect(pending).resolves.toEqual({ sent: true });
	});
});

describe("liveArtifactClientScript", () => {
	it("cannot be broken out of by config text", () => {
		expect(liveArtifactClientScript({ ...config, transport: "http", base: "/</script><b>/" })).not.toContain("</script><b>");
	});
});
