import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";

/** What stands where an older context_list of the agent was, once a later edit took it along. */
const CLEARED_LIST = "an earlier context_list was here";
const output = scenariosInMemory(["context-edit", "context-fold-block", "context-limits"]);

describe("H10a: the model edits its own context", () => {
	type View = { outcome: string; toolResults: string[]; raw: string[][]; meters: string[][] };
	type Out = {
		replaced: View;
		overReplaced: View;
		refused: View;
		dropped: View;
		loop: View;
		contextEdits: { targetId: string; replacement: unknown }[];
		transcriptText: string;
		park: { parkedOutcome: string; parked: string[]; approvedOutcome: string; approval: { ran?: { name: string; isError?: boolean; output?: string }[] } & Record<string, unknown>; edits: unknown[] };
		stop: { outcome: string; toolResults: string[]; edits: { targetId: string; replacement: unknown }[] };
	};
	const content = (raw: string) => {
		const message = JSON.parse(raw) as { content?: unknown };
		return typeof message.content === "string" ? message.content : JSON.stringify(message.content);
	};
	/** Up to its fresh meter, every call starts with the whole call before it. */
	const extend = (calls: string[][]) => calls.slice(1).map((call, index) => calls[index].slice(0, -1).every((message, at) => call[at] === message));
	/** Every earlier meter line keeps its bytes; the soft-limit work builds on this. */
	const isMeterLine = (message: string) => JSON.parse(message).role === "user" && message.includes('"text":"[dev3 meter] ');
	/** `before` with its message at `at` edited: what precedes it untouched, and after it only the old meter lines gone. */
	const editedAt = (before: string[], at: number, edited: string) => [...before.slice(0, at), edited, ...before.slice(at + 1).filter((message) => !isMeterLine(message))];

	it("changes nothing before the edit's commit, then exactly the replaced tool result, in place", () => {
		const { replaced } = output<Out>("context-edit");
		expect(replaced.outcome).toBe("settled");
		expect(replaced.toolResults[1]).toMatch(/^context_edit: Queued 1 edit \(~\d+ tokens to free, estimated\)\. They take effect from your next call: its meter line says what the context holds then/);
		const [, listed, edited] = replaced.raw;
		expect(extend(replaced.raw.slice(0, 2))).toEqual([true]);
		const before = listed.slice(0, -1);
		const changed = before.findIndex((message, at) => edited[at] !== message);
		expect(content(before[changed])).toContain("hello-from-tool");
		expect(content(edited[changed])).toBe("bash printed a greeting");
		const expected = editedAt(before, changed, edited[changed]);
		expect(expected.length).toBeLessThan(before.length);
		expect(edited.slice(0, expected.length)).toEqual(expected);
	});

	it("drops a whole exchange, its tool results with it, and leaves everything before it byte-identical, meter lines too (N1)", () => {
		const { dropped } = output<Out>("context-edit");
		const [, listed, edited] = dropped.raw;
		const before = listed.slice(0, -1);
		const called = (message: string) => ((JSON.parse(message).tool_calls ?? []) as { function: { name: string } }[]).map((c) => c.function.name).join();
		const first = before.findIndex((message) => called(message) === "read,bash");
		expect(first).toBeGreaterThan(1);
		// An earlier edit already took the dropped call's own line: the break is at the call itself, and every old line after it goes.
		expect(edited.slice(0, first)).toEqual(before.slice(0, first));
		const rest = before.slice(first + 3).filter((message) => !isMeterLine(message));
		expect(rest.length).toBeGreaterThan(3);
		const isList = (message: string) => JSON.parse(message).role === "tool" && content(message).includes("can be edited or folded");
		const after = edited.slice(first, first + rest.length);
		expect(after).toEqual(rest.map((message, at) => (isList(message) && after[at].includes(CLEARED_LIST) ? after[at] : message)));
		// The batch's own results; a later context_list only quotes them.
		const isBatchResult = (message: string) => JSON.parse(message).role === "tool" && (content(message).startsWith("# contract worktree") || content(message) === "batch\n");
		expect(before.filter(isBatchResult)).toHaveLength(2);
		expect(edited.filter(isBatchResult)).toEqual([]);
		// The meter lines before the dropped exchange keep their bytes and order (N1).
		const [was, now] = [dropped.meters[1], dropped.meters[2].slice(0, -1)];
		expect(now).toEqual(was.slice(0, now.length));
	});

	it("does not run a parked context_edit on approval, and tells the model to call it again (review 2686 W1)", () => {
		const { park } = output<Out>("context-edit");
		expect(park.parkedOutcome).toBe("settled");
		expect(park.parked).toEqual(["context_edit", "bash"]);
		expect(park.approvedOutcome).toBe("settled");
		expect(JSON.stringify(park.approval)).toContain("only works inside your own turn");
		expect(JSON.stringify(park.approval)).toContain("pair-ran");
		expect(park.edits).toEqual([]);
	});

	describe("a block folded in a user message (request 1)", () => {
		type Fold = {
			outcome: string;
			toolResults: string[];
			raw: string[][];
			typed: string;
			promptChars: number;
			expected: { first: string; second: string };
			folds: { kind: string; target: string; summary: string; block: { n: number; lines: number } }[];
			edits: string[];
			historyKeepsLog: boolean;
			transcriptFolds: { block: number; kind: string; lines: number; summary: string; at: [number, number] }[];
			usage: { freedTokens: number };
		};
		const userOf = (call: string[]) => call.map((message) => JSON.parse(message) as { role: string; content: unknown }).find((message) => message.role === "user" && JSON.stringify(message.content).includes("Do not touch package.json"));
		const textOf = (message: { content: unknown } | undefined) =>
			typeof message?.content === "string" ? message.content : ((message?.content ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("");

		it("sends the log until the fold commits, then the typed words verbatim and the marker in its place, nothing else changed", () => {
			const out = output<Fold>("context-fold-block");
			expect(out.outcome).toBe("settled");
			expect(out.promptChars).toBeGreaterThan(150_000);
			expect(out.toolResults[0]).toMatch(/^context_list: .*\n\[\w+\/b1\] block in a user message · ~\d+ tokens · a block of 3,400 lines/s);
			expect(out.toolResults[1]).toMatch(/^context_edit: Queued 1 edit \(~\S+ tokens to free, estimated\)/);
			const [, listed, folded] = out.raw;
			expect(textOf(userOf(listed))).toContain("line 3400: GET");
			const after = textOf(userOf(folded));
			expect(after.startsWith(`${out.typed}\n\n[Folded by the agent, not the user's words: a block of 3,400 lines`)).toBe(true);
			expect(after).toContain("Summary: build log: 3,400 GET lines, all 200; nothing failing in it");
			expect(after).not.toContain("line 1: GET");
			// Only the user message changed; everything before the fresh call's own messages keeps its bytes.
			const before = listed.slice(0, -1);
			const at = before.findIndex((message, index) => folded[index] !== message);
			const expected = [...before.slice(0, at), folded[at], ...before.slice(at + 1).filter((message) => !textOf(JSON.parse(message)).startsWith("[dev3 meter]"))];
			expect(JSON.parse(before[at]).role).toBe("user");
			expect(folded.slice(0, expected.length)).toEqual(expected);
		});
	});

	it("stores the edits append-only and keeps the raw history for the user", () => {
		const out = output<Out>("context-edit");
		expect(out.contextEdits.map((edit) => edit.replacement).filter((replacement) => !JSON.stringify(replacement).includes(CLEARED_LIST))).toEqual([
			{ content: [{ type: "text", text: "bash printed a greeting" }] },
			null,
			null,
			null,
			null,
			null,
			{ content: [{ type: "text", text: "loop ok" }] },
		]);
		expect(out.transcriptText).toContain("hello-from-tool");
		expect(out.transcriptText).toContain("# contract worktree");
	});
});

describe("H10b: soft and hard context limits", () => {
	type Out = {
		softMeters: string[][][];
		repeatMeters: string[][][];
		plainMeters: string[][][];
		changed: { meters: string[][][]; records: unknown[]; plainRecords: unknown[]; softRecords: number; users: string[] };
		astra: Record<"wide" | "mini" | "miniAccount" | "account" | "override" | "switch", unknown[]>;
		astraSwitchMeters: string[][][];
		hard: { outcomes: string[]; compactions: number };
		roomy: { outcomes: string[]; compactions: number };
		midRun: { outcome: string; lastText: string; order: string[] };
		budget: Record<"changed" | "above" | "none", string[][]>;
	};
	const WORDS = / · over the 20 soft limit, pi compacts at 75: cleanup on until the context reads 10 or less, \d+ to go: before more work, one large batch of context_edit\/context_fold on stale bulky output and finished topics$/;
	const BELOW = / · cleanup on until the context reads 10 or less, 5 to go: before more work, [^·]*$/;
	/** The window is 100 tokens, and pi compacts at 75. */
	const readingOf = (line: string) => Number(line.match(/ context (\d+) of 75 tokens/)?.[1] ?? Number.NaN);

	it("names the soft limit on every line at or above it, and keeps the cleanup on below it once it was crossed", () => {
		const { softMeters } = output<Out>("context-limits");
		const calls = softMeters.flat();
		for (const meters of calls) {
			const crossed = meters.findIndex((line) => readingOf(line) >= 20);
			meters.forEach((line, at) => {
				expect(WORDS.test(line)).toBe(readingOf(line) >= 20);
				expect(BELOW.test(line)).toBe(crossed >= 0 && at > crossed && readingOf(line) < 20);
			});
		}
		// Each later message's first call reads the 25 % its previous turn ended on.
		const firstCalls = (calls[calls.length - 1] as string[]).filter((line) => line.includes(" · call 1 · ") && !line.startsWith("[dev3 meter] message 1 "));
		expect(firstCalls).toHaveLength(2);
		for (const line of firstCalls) expect(line).toMatch(WORDS);
	});

	it("has pi compact past the hard limit, and not under it", () => {
		const { hard, roomy } = output<Out>("context-limits");
		expect(hard.outcomes).toEqual(["settled", "settled"]);
		expect(hard.compactions).toBeGreaterThan(0);
		expect(roomy).toEqual({ outcomes: ["settled", "settled"], compactions: 0 });
	});
});

