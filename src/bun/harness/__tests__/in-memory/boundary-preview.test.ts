import * as pi from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";
import { previewInPlace, rememberSessionPath } from "../../session-path";

const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const reply = { role: "assistant" as const, content: [{ type: "text" as const, text: "ok" }], api: "x", provider: "p", model: "m", usage, stopReason: "stop" as const, timestamp: 1 };

describe("the context an extension's drafts would leave", () => {
	it("previews a boundary's drafts as pi does and leaves the session alone", () => {
		vi.useFakeTimers({ now: 1_700_000_000_000 });
		try {
			const manager = pi.SessionManager.inMemory("/work");
			rememberSessionPath(pi, manager);
			const [first, kept, last] = ["one", "two", "three"].map((text) => { const id = manager.appendMessage({ role: "user", content: text, timestamp: 1 }); manager.appendMessage(reply); return id; });
			const session = Object.assign(Object.create(pi.AgentSession.prototype), { _cwd: "/work" }) as Record<string, (drafts: unknown[]) => pi.SessionManager>;
			Object.defineProperty(session, "sessionManager", { value: manager });
			const drafts = [
				{ type: "context_edit", targetId: first, replacement: null },
				{ type: "context_edit", targetId: last, replacement: { content: "long" } },
				{ type: "custom_message", customType: "told", content: "note", display: true },
				{ type: "compaction", summary: "so far", firstKeptEntryId: kept },
				{ type: "context_edit", targetId: last, replacement: { content: "short" } },
			];
			const said = () => {
				const { entries, ...context } = session._createBoundaryPreviewManager(drafts).buildSessionProjection();
				return { ...context, entries: entries.map(({ sourceEntry, messages }) => ({ type: sourceEntry.type, messages })) };
			};
			const before = manager.getEntries();
			const byPi = said();
			previewInPlace(pi, session);
			expect(JSON.stringify(said())).toBe(JSON.stringify(byPi));
			expect(JSON.stringify(byPi)).toContain("short");
			expect(manager.getEntries()).toEqual(before);
			expect(session._createBoundaryPreviewManager([])).toBe(manager);
		} finally {
			vi.useRealTimers();
		}
	});
});
