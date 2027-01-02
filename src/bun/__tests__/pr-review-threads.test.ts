import { describe, expect, it } from "vitest";
import type { PROpenReviewThread, Task } from "../../shared/types";
import { PR_REVIEW_FIRST_SIGHT_WINDOW_MS, planReviewThreadPickup, taskTakesReviewPickup, threadAwaitsAgent } from "../pr-review-threads";

const NOW = Date.parse("2026-12-16T12:00:00.000Z");
const RECENT = new Date(NOW - 5 * 60_000).toISOString();
const OLD = new Date(NOW - PR_REVIEW_FIRST_SIGHT_WINDOW_MS - 60_000).toISOString();

function thread(id: string, last: Partial<PROpenReviewThread["lastComment"]> = {}, overrides: Partial<PROpenReviewThread> = {}): PROpenReviewThread {
	return {
		id,
		path: "src/a.ts",
		line: 3,
		isOutdated: false,
		commentCount: 1,
		lastComment: { id: `c-${id}`, url: `https://github.com/acme/app/pull/7#discussion_r${id.length}`, createdAt: RECENT, author: "alice", isBot: false, association: "MEMBER", ...last },
		...overrides,
	};
}

describe("threadAwaitsAgent", () => {
	it("acts on members, apps and the author's own note, never on a stranger or the agent's reply", () => {
		expect(threadAwaitsAgent(thread("a"), "me")).toBe(true);
		expect(threadAwaitsAgent(thread("b", { author: "coderabbitai[bot]", isBot: true, association: "NONE" }), "me")).toBe(true);
		expect(threadAwaitsAgent(thread("c", { author: "me", association: "NONE" }), "me")).toBe(true);
		expect(threadAwaitsAgent(thread("d", { association: "NONE" }), "me")).toBe(false);
		expect(threadAwaitsAgent(thread("e", { author: "Me", association: "OWNER" }, { commentCount: 2 }), "me")).toBe(false);
	});
});

describe("planReviewThreadPickup", () => {
	it("on first sight of a PR announces recent threads and files old ones as seen", () => {
		const plan = planReviewThreadPickup({
			prNumber: 7, prAuthor: "me", now: NOW, record: null,
			threads: [thread("new"), thread("old", { createdAt: OLD })],
		});
		expect(plan.fresh.map((t) => t.id)).toEqual(["new"]);
		expect(plan.seen).toEqual(["c-old"]);
	});

	it("never repeats a handled comment, but a newer reviewer reply is news", () => {
		const plan = planReviewThreadPickup({
			prNumber: 7, prAuthor: "me", now: NOW,
			record: { prNumber: 7, seen: ["c-a", "c-b"] },
			threads: [thread("a", { createdAt: OLD }), thread("b", { id: "c-b2" }, { commentCount: 3 })],
		});
		expect(plan.fresh.map((t) => t.lastComment.id)).toEqual(["c-b2"]);
	});
});

describe("taskTakesReviewPickup", () => {
	it("leaves foreign code, review tasks and busy agents alone", () => {
		const base = { worktreePath: "/wt", status: "review-by-user" } as Task;
		expect(taskTakesReviewPickup(base)).toBe(true);
		expect(taskTakesReviewPickup({ ...base, foreignCode: true })).toBe(false);
		expect(taskTakesReviewPickup({ ...base, taskType: "pr-review" })).toBe(false);
		expect(taskTakesReviewPickup({ ...base, status: "in-progress" })).toBe(false);
	});
});
