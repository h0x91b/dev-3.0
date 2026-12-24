import { expect, it } from "vitest";
import { kindListToSend, NO_SUBAGENT_KINDS, SUBAGENT_KIND_LIST_MESSAGE_TYPE, subagentKindListExtension } from "../subagent-kind-list";

const sent = (content: unknown) => ({ role: "custom", customType: SUBAGENT_KIND_LIST_MESSAGE_TYPE, content });
const user = { role: "user", content: "hi" };

it.each([
	["a first list", [user], "A", "A"],
	["nothing while it stands", [sent("A"), user], "A", null],
	["nothing when it was stored in parts", [sent([{ type: "text", text: "A" }])], "A", null],
	["a changed list", [sent("A"), user], "B", "B"],
	["the list again when the newest one differs", [sent("A"), sent("B")], "A", "A"],
	["that none are left", [sent("A")], null, NO_SUBAGENT_KINDS],
	["that only once", [sent("A"), sent(NO_SUBAGENT_KINDS)], null, null],
	["nothing to a chat that never had one", [user], null, null],
	["nothing for a user's text that looks like one", [{ role: "user", customType: SUBAGENT_KIND_LIST_MESSAGE_TYPE, content: "A" }], null, null],
])("sends %s", (_what, messages, list, expected) => expect(kindListToSend(messages, list)).toBe(expected));

it("brings the list back after a compaction inside a run, and not after a finished reply", () => {
	const steered: unknown[] = [];
	const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
	(subagentKindListExtension("A") as unknown as (pi: unknown) => void)({ on: (name: string, handler: never) => (handlers[name] = handler), sendMessage: (message: unknown) => steered.push(message) });
	const ctx = (last: string) => ({ sessionManager: { buildSessionProjection: () => ({ messages: [user] }), getBranch: () => [{ type: "message", message: { role: last } }] } });
	handlers.session_compact({ willRetry: false }, ctx("assistant"));
	expect(steered).toEqual([]);
	handlers.session_compact({ willRetry: false }, ctx("toolResult"));
	expect(steered).toEqual([expect.objectContaining({ content: "A", display: false })]);
});
