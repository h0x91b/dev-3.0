import { describe, expect, it } from "vitest";
import { placeRecordedPaneSession, type SessionPane } from "../pane-session-capture";

const entry = (paneId: string | null, sessionId: string | null, extra: Partial<SessionPane> = {}): SessionPane =>
	({ paneId, agentCmd: "claude", sessionId, agentId: "claude", configId: null, ...extra });

describe("placeRecordedPaneSession", () => {
	it("binds nothing when the pane already carries it, the session id differs, two entries share it, or the entry has another pane", () => {
		expect(placeRecordedPaneSession([entry("%1", "a")], "%1", "a"), "already carried").toBeNull();
		expect(placeRecordedPaneSession([entry(null, "a")], "%9", "teammate"), "different session id").toBeNull();
		expect(placeRecordedPaneSession([entry(null, "a"), entry(null, "a")], "%1", "a"), "two paneless entries").toBeNull();
		expect(placeRecordedPaneSession([entry("%2", "a")], "%1", "a"), "entry has another pane").toBeNull();
	});
});
