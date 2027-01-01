import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { HarnessConversation } from "../../../shared/harness-conversation";
import { useChatWindow } from "../useChatWindow";
import { USER_WORDS_ATTR, useUserJump } from "../user-jump";

vi.mock("../../rpc", () => ({ api: { request: {} } }));

it("starts at the newest user message again after returning to Latest", async () => {
	const stream = document.createElement("div");
	const messages = ["first", "last"].map((id) => {
		const row = document.createElement("div");
		row.setAttribute(USER_WORDS_ATTR, "");
		row.textContent = id;
		row.getBoundingClientRect = () => new DOMRect(0, 0, 100, 50);
		stream.append(row);
		return { id, role: "user", text: id, at: "" };
	});
	const conversation = { sessionId: "s", messages, truncated: false } as HarnessConversation;
	let position = "end";
	const view = { current: {
		scroller: () => stream, stream: () => stream, room: () => null, landOn: vi.fn(),
		isFollowing: () => position === "end", jumpToLatest: () => { position = "end"; },
		centre: (place: Range | Element) => { position = (place as Element).textContent ?? ""; },
	} };
	const { result, rerender } = renderHook(() => {
		const chat = { projectId: "p", taskId: "t", view };
		const paging = useChatWindow({ ...chat, conversation, liveRows: 0, refreshTail: async () => {}, openStep: vi.fn() });
		return useUserJump({ ...chat, paging, atEnd: view.current.isFollowing(), onFailed: vi.fn(), onLanded: vi.fn() });
	});
	await act(() => result.current.jump("previous"));
	expect(position).toBe("last");
	rerender();
	act(() => result.current.toLatest());
	expect(position).toBe("end");
	rerender();
	await act(() => result.current.jump("previous"));
	expect(position).toBe("last");
});
