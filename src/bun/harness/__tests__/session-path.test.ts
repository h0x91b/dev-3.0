import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { buildSessionProjection, sessionEntryToContextMessages, SessionManager } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";
import { forgetSessionPath, previewInPlace, rememberSessionPath } from "../session-path";
import { seeded } from "./load-bench/workload";

type Manager = ReturnType<typeof SessionManager.inMemory>;
const build = vi.fn(buildSessionProjection);
const pi = { buildSessionProjection: build, sessionEntryToContextMessages } as never;
const open = (): Manager => {
	const manager = SessionManager.inMemory("/work");
	rememberSessionPath(pi, manager);
	return manager;
};
const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const user = (manager: Manager, text: string) => manager.appendMessage({ role: "user", content: [{ type: "text", text }], timestamp: 1 } as never);
const reply = (manager: Manager, model: string) => manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "ok" }], api: "x", provider: "p", model, usage, stopReason: "stop", timestamp: 1 } as never);

/** What pi itself says, from the same entries and without anything kept. */
const fresh = (manager: Manager) => {
	const plain = new Map(manager.getEntries().map((entry: SessionEntry) => [entry.id, entry]));
	const path: SessionEntry[] = [];
	for (let entry = plain.get(manager.getLeafId() ?? ""); entry; entry = plain.get(entry.parentId ?? "")) path.unshift(entry);
	return { path, projection: buildSessionProjection(manager.getEntries(), manager.getLeafId(), plain) };
};
const agrees = (manager: Manager, when: string) => {
	const { path, projection } = fresh(manager);
	expect(manager.getBranch(), when).toEqual(path);
	expect(manager.buildSessionProjection(), when).toEqual(projection);
};

describe("a session that keeps its path", () => {
	it.each([1, 2, 3, 4, 5, 6])("says what pi says after any mix of appends, edits, compactions and branches (%i)", (seed) => {
		const manager = open();
		agrees(manager, "empty");
		for (let step = 0; step < 220; step++) {
			const roll = seeded(seed, step);
			const branch = manager.getBranch();
			const any = branch[Math.floor(seeded(seed, step, 1) * branch.length)];
			const kind = Math.floor(roll * 14);
			if (kind <= 2 || !any) user(manager, `q${step}`);
			else if (kind <= 4) reply(manager, `m${step % 3}`);
			else if (kind === 5) manager.appendCustomEntry("note", { step });
			else if (kind === 6) manager.appendCustomMessageEntry("told", `c${step}`, true);
			else if (kind === 7) manager.appendModelChange("p", `m${step}`);
			else if (kind === 8) manager.appendThinkingLevelChange(step % 2 ? "high" : "low");
			else if (kind === 9 && any.type === "message") manager.appendContextEdit(any.id, step % 2 ? null : { content: "short" });
			else if (kind === 10 && seeded(seed, step, 2) < 0.4) manager.appendCompaction(`s${step}`, any.id, 10);
			else if (kind === 11 && seeded(seed, step, 2) < 0.4) manager.branch(any.id);
			else if (kind === 12 && seeded(seed, step, 2) < 0.2) manager.branchWithSummary(any.id, `b${step}`);
			else if (kind === 13 && seeded(seed, step, 2) < 0.1) manager.resetLeaf();
			else manager.appendUsage("side", "p", "m", usage as never);
			// Not after every step: several entries must also arrive between two reads.
			if (seeded(seed, step, 3) < 0.5) agrees(manager, `seed ${seed}, step ${step}, kind ${kind}`);
		}
		agrees(manager, "at the end");
	});

	it("builds the context anew only for what changes earlier entries", () => {
		const manager = open();
		const first = user(manager, "one");
		manager.buildSessionProjection();
		build.mockClear();
		for (let turn = 0; turn < 20; turn++) {
			reply(manager, "m");
			manager.appendCustomEntry("stamp", {});
			manager.buildSessionProjection();
			manager.buildSessionProjection();
		}
		expect(build).not.toHaveBeenCalled();
		manager.appendContextEdit(first, null);
		manager.buildSessionProjection();
		manager.buildSessionProjection();
		expect(build).toHaveBeenCalledTimes(1);
	});

	it("hands out copies: a caller that reverses or fills them changes nothing", () => {
		const manager = open();
		user(manager, "one");
		reply(manager, "m");
		manager.getBranch().reverse().pop();
		const { entries, messages } = manager.buildSessionProjection();
		messages.length = 0;
		entries.length = 0;
		agrees(manager, "after a caller's changes");
	});

	it("follows a replaced entry once told, a write that failed and another session", () => {
		const manager = open();
		const id = user(manager, "secret");
		reply(manager, "m");
		manager.buildSessionProjection();
		const inside = manager as unknown as { fileEntries: SessionEntry[]; byId: Map<string, SessionEntry>; _persist(entry: unknown): void };
		const at = inside.fileEntries.findIndex((entry) => entry.id === id);
		const erased = { type: "custom", customType: "dev3-erased", id, parentId: null, timestamp: "2026-12-25T00:00:00.000Z" } as SessionEntry;
		inside.fileEntries[at] = erased;
		inside.byId.set(id, erased);
		forgetSessionPath(manager);
		expect(JSON.stringify(manager.buildSessionProjection())).not.toContain("secret");
		agrees(manager, "replaced");

		inside._persist = () => { throw new Error("ENOSPC"); };
		expect(() => user(manager, "never stored")).toThrow("ENOSPC");
		agrees(manager, "a failed write");
		inside._persist = () => {};
		user(manager, "stored");
		agrees(manager, "the write after it");

		manager.newSession();
		agrees(manager, "a new session");
		user(manager, "again");
		agrees(manager, "its first message");
	});

	it("refuses a pi whose session it does not know", () => {
		expect(() => rememberSessionPath(pi, {})).toThrow("This pi build");
		expect(() => previewInPlace({})).toThrow("This pi build");
	});

	it("previews a boundary on the session itself, and on pi's copy once an extension drafted something", () => {
		const copy = vi.fn(() => ({ copied: true }));
		const session = { sessionManager: open(), _createBoundaryPreviewManager: copy as (drafts: unknown[]) => object };
		previewInPlace(session);
		expect(session._createBoundaryPreviewManager([])).toBe(session.sessionManager);
		expect(session._createBoundaryPreviewManager([{ type: "custom" }])).toEqual({ copied: true });
	});
});
