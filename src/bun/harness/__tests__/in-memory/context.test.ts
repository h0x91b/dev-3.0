import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { LARGE_CHAT_WORDS } from "../../delegation";
import { MEASURED_OVERHEAD_TOKENS } from "../fixtures/fake-openai";
import { scenariosInMemory } from "../fixtures/in-memory";

const output = scenariosInMemory(["context-edit", "context-cleanup", "context-projection", "meter-cut", "context-fold-block", "context-fold-topic", "abort-compact-fold", "context-limits", "no-agent-compact", "context-boundary", "context-boundary-turns", "luna-compact"]);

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

	it("drops an exchange whose result it already replaced, the one stacking allowed (review 2686 N3)", () => {
		const { overReplaced } = output<Out>("context-edit");
		expect(overReplaced.toolResults[1]).toMatch(/^context_edit: Queued 2 edits /);
		const [, listed, edited] = overReplaced.raw;
		expect(listed.some((message) => content(message) === "bash printed a greeting")).toBe(true);
		expect(edited.some((message) => content(message) === "bash printed a greeting")).toBe(false);
	});

	it("refuses an edit it does not allow, and edits nothing", () => {
		const { refused } = output<Out>("context-edit");
		expect(refused.toolResults[1]).toMatch(/^context_edit: Nothing was edited:\n\[\w+\]: a reply cannot be replaced; drop it, with its tool results$/);
		expect(extend(refused.raw)).toEqual([true, true]);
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
		expect(edited.slice(first, first + rest.length)).toEqual(rest);
		// The batch's own results; a later context_list only quotes them.
		const isBatchResult = (message: string) => JSON.parse(message).role === "tool" && (content(message).startsWith("# contract worktree") || content(message) === "batch\n");
		expect(before.filter(isBatchResult)).toHaveLength(2);
		expect(edited.filter(isBatchResult)).toEqual([]);
		// The meter lines before the dropped exchange keep their bytes and order (N1).
		const [was, now] = [dropped.meters[1], dropped.meters[2].slice(0, -1)];
		expect(now).toEqual(was.slice(0, now.length));
	});

	it("edits a finished step of the same turn, after one prompt, and nothing else (review 2686 W2)", () => {
		const { loop } = output<Out>("context-edit");
		expect(loop.outcome).toBe("settled");
		expect(loop.toolResults[2]).toMatch(/^context_edit: Queued 1 edit /);
		const [, , listed, edited] = loop.raw;
		const before = listed.slice(0, -1);
		const changed = before.findIndex((message, at) => edited[at] !== message);
		expect(content(before[changed])).toBe("loop-output-in-this-turn\n");
		expect(content(edited[changed])).toBe("loop ok");
		const expected = editedAt(before, changed, edited[changed]);
		expect(edited.slice(0, expected.length)).toEqual(expected);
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

	it("commits what context_edit queued when the turn is stopped during a sibling call (review 2686 N4)", () => {
		const { stop } = output<Out>("context-edit");
		expect(stop.outcome).toBe("aborted");
		expect(stop.edits.map((edit) => edit.replacement)).toEqual([null, null]);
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

		it("reads the original on by line ranges after the fold (the user's check)", () => {
			const out = output<Fold>("context-fold-block");
			expect(out.toolResults[2]).toBe(`context_read: Lines 1000-1049 of 3400:\n${out.expected.first}\n[Next: offset=1050]`);
			expect(out.toolResults[3]).toBe(`context_read: Lines 1050-1099 of 3400:\n${out.expected.second}\n[Next: offset=1100]`);
		});

		it("records the fold beside its one edit, keeps the log in the user's history, and counts what it freed", () => {
			const out = output<Fold>("context-fold-block");
			expect(out.folds).toEqual([expect.objectContaining({ kind: "block", summary: "build log: 3,400 GET lines, all 200; nothing failing in it", block: expect.objectContaining({ n: 1, lines: 3_400 }) })]);
			expect(out.edits).toEqual([out.folds[0].target]);
			expect(out.historyKeepsLog).toBe(true);
			// The view learns which block is folded, and what the agent holds in its place.
			expect(out.transcriptFolds).toEqual([{ block: 1, kind: "fenced", lines: 3_400, chars: expect.any(Number), summary: out.folds[0].summary, at: [out.typed.length + 2, out.promptChars] }]);
			expect(out.usage.freedTokens).toBeGreaterThan(30_000);
		});
	});

	describe("a finished topic folded into one summary (request 2)", () => {
		type Topic = {
			outcomes: string[];
			toolResults: string[];
			raw: string[][][];
			folds: { kind: string; from: string; entries: string[]; keep: string[]; userMessages: number; done: string; decided: string; open: string }[];
			edits: { targetId: string; dropped: boolean }[];
			userIds: string[];
			transcript: { id: string; role: string; topic?: string; text?: string; dropped?: boolean; topicFold?: { messages: number; userMessages: number; kept: number } }[];
		};
		const parsed = (call: string[]) => call.map((message) => JSON.parse(message) as { role: string; content: unknown });
		const textOf = (message: { content: unknown }) =>
			typeof message.content === "string" ? message.content : ((message.content ?? []) as { text?: string }[]).map((part) => part.text ?? "").join("");
		// dev3's meter lines are rewritten on every call: they are not the conversation.
		const conversation = (call: string[]) => call.filter((message) => !textOf(JSON.parse(message)).startsWith("[dev3 meter]"));

		it("lists the finished turns, folds the first two, and reads the folded topic back as an index", () => {
			const out = output<Topic>("context-fold-topic");
			expect(out.outcomes).toEqual(["settled", "settled", "settled", "settled"]);
			const [from, second] = out.userIds;
			expect(out.toolResults[0]).toContain(`Finished turns, for context_fold`);
			expect(out.toolResults[0]).toMatch(new RegExp(`\\[${from}\\] turn · 4 entries · ~\\d+ tokens · topic-work 1 → work 1 done\\n\\[${second}\\] turn · 4 entries`));
			expect(out.toolResults[1]).toMatch(/^context_fold: Queued the fold of 8 messages \(~\S+ tokens to free, estimated\)/);
			expect(out.toolResults[2]).toContain(`The 8 messages of the folded topic, in order:\n[${from}] user · ~`);
		});

		it("sends the summary in the first message's place with its words verbatim, none of the closed work, and the rest unchanged (the user's check, context half)", () => {
			const out = output<Topic>("context-fold-topic");
			const [from] = out.userIds;
			const [, before, after] = out.raw[2];
			const closed = /topic-[12]-output-line|topic-work 2|work [12] done/;
			expect(before.slice(0, before.findIndex((message) => message.includes('"topic-fold"'))).some((message) => closed.test(message))).toBe(true);
			for (const call of [after, out.raw[3][0]]) {
				const messages = parsed(call).filter((message) => message.role !== "system");
				const carrier = textOf(messages[0]);
				expect(messages[0].role).toBe("user");
				expect(carrier.startsWith("[Topic folded by the agent, not the user's words: 8 messages, 2 of them the user's.")).toBe(true);
				expect(carrier).toContain("Done: added the retry to the uploader and its test\nDecided: three attempts, no backoff\nStill open: the docs still say one attempt");
				expect(carrier).toContain(`[User message ${from}:]\ntopic-work 1\n[End of folded topic]`);
				// The topic's place: everything before this turn's prompt (its listing still previews the closed output).
				expect(call.slice(0, call.findIndex((message) => message.includes('"topic-fold"'))).some((message) => closed.test(message))).toBe(false);
			}
			// Everything after the topic keeps its bytes: this turn's prompt, its listing and its fold call.
			const tail = (call: string[]) => conversation(call).slice(conversation(call).findIndex((message) => message.includes('"topic-fold"')));
			expect(tail(after).slice(0, tail(before).length)).toEqual(tail(before));
		});

		it("records the topic beside its edits and marks its messages in the user's history, which keeps them whole", () => {
			const out = output<Topic>("context-fold-topic");
			const [from, second] = out.userIds;
			expect(out.folds).toEqual([expect.objectContaining({ kind: "topic", from, keep: [from], userMessages: 2, open: "the docs still say one attempt" })]);
			expect(out.folds[0].entries).toHaveLength(8);
			expect(out.edits).toEqual(out.folds[0].entries.map((targetId) => ({ targetId, dropped: targetId !== from })));
			const inTopic = out.transcript.filter((message) => message.topic === from);
			expect(inTopic.map((message) => message.id)).toEqual(out.transcript.slice(0, 6).map((message) => message.id));
			expect(inTopic.find((message) => message.id === second)?.text).toBe("topic-work 2");
			expect(out.transcript[0].topicFold).toEqual(expect.objectContaining({ messages: 8, userMessages: 2, kept: 1 }));
			expect(out.transcript.some((message) => message.dropped)).toBe(false);
			expect(out.transcript.slice(6).every((message) => message.topic === undefined)).toBe(true);
		});
	});

	describe("folds after a stopped /compact, and across a change of dev3's system text (seq 3046)", () => {
		type Variant = {
			outcomes: string[];
			foldToolResults: string[];
			foldRaw: string[][];
			nextRaw: string[][];
			userIds: string[];
			folds: { kind: string; from: string; entries: string[]; keep: string[] }[];
			edits: { targetId: string; dropped: boolean }[];
			compactions: number;
			systemMessages: number;
			summaryRequests: number;
		};
		type Out = Record<"none" | "inflight" | "complete" | "prior" | "notes" | "agentMessages" | "agentMessagesNotes", Variant> & {
			late: { compactions: number; entries: number; entriesBefore: number };
		};
		const FOLDED_OUTPUT = /topic-afold-[12]-output-line/;
		/** What a turn's first call after both folds sends: the two summaries with their kept words, none of the folded output. */
		const expectBothFolded = (variant: Variant) => {
			const turnId = (n: number) => variant.foldToolResults[0].match(new RegExp(`^\\[([^\\]]+)\\] turn · .* · afold-work ${n} → work ${n} done$`, "m"))?.[1];
			const [first, second] = [turnId(1), turnId(2)];
			expect(first && second).toBeTruthy();
			for (const call of [variant.foldRaw[3], variant.nextRaw[0]]) {
				// Before the fold turn's prompt: its own listing still previews the output it folded.
				const sent = call.slice(0, call.findIndex((message) => message.includes('"afold-fold'))).join("\n");
				expect(sent).toContain("Done: first topic: wrote the parser");
				expect(sent).toContain(`[User message ${first}:]\\nafold-work 1`);
				expect(sent).toContain("Done: second topic: wrote the printer");
				expect(sent).toContain(`[User message ${second}:]\\nafold-work 2`);
				expect(FOLDED_OUTPUT.test(sent)).toBe(false);
			}
			expect(variant.folds.map((fold) => fold.keep)).toEqual([[first], [second]]);
			expect(variant.foldToolResults[4]).toContain("The 4 messages of the folded topic, in order:");
			expect(variant.foldToolResults[5]).toContain("The 4 messages of the folded topic, in order:");
		};

		it("folds in the same session after a /compact stopped in flight, with no second summary", () => {
			const out = output<Out>("abort-compact-fold");
			for (const name of ["inflight", "prior"] as const) {
				const variant = out[name];
				expect(variant.outcomes.slice(-3)).toEqual(["aborted", "settled", "settled"]);
				expect(variant.compactions).toBe(name === "prior" ? 1 : 0);
				expect(variant.summaryRequests).toBe(1);
				expectBothFolded(variant);
			}
			expectBothFolded(out.none);
			// The stopped summary's answer, had it come late, changed nothing in the session.
			expect(out.late).toEqual({ compactions: 0, entries: out.late.entriesBefore, entriesBefore: out.late.entriesBefore });
		});

		it("offers nothing from before a compaction that ran: that loss is the compaction's, not a fold's", () => {
			const { complete } = output<Out>("abort-compact-fold");
			expect(complete.compactions).toBe(1);
			expect(complete.foldToolResults[0]).not.toContain("Finished turns, for context_fold");
			expect(complete.folds).toEqual([]);
		});

		it("applies folds whose turns hold the system message pi records when the task's notes change, instead of queueing and dropping them", () => {
			const { notes, agentMessages, agentMessagesNotes } = output<Out>("abort-compact-fold");
			expect(notes.systemMessages).toBeGreaterThan(2);
			expectBothFolded(notes);
			// The coordinator's case: three peer messages with board snapshots, folded as one span with nothing kept.
			for (const variant of [agentMessages, agentMessagesNotes]) {
				expect(variant.folds).toHaveLength(1);
				expect(variant.folds[0].entries).toHaveLength(12);
				expect(variant.foldToolResults[2]).toContain("The 12 messages of the folded topic, in order:");
				const call = variant.nextRaw[0];
				expect(/topic-afold-[123]-output-line/.test(call.slice(0, call.findIndex((message) => message.includes('"afold-span'))).join("\n"))).toBe(false);
			}
			expect(agentMessagesNotes.edits.map((edit) => edit.targetId)).toEqual(agentMessagesNotes.folds[0].entries);
		});
	});

	it("stores the edits append-only and keeps the raw history for the user", () => {
		const out = output<Out>("context-edit");
		expect(out.contextEdits.map((edit) => edit.replacement)).toEqual([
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

describe("a cleanup from the soft limit down to its target", () => {
	// The agent is scripted and compliant: it cleans only while the newest meter line asks. What this proves is the host's.
	type Out = { lines: { coordinator: string[][]; ordinary: string[][] }; sent: string[][]; toolResults: string[][]; outcomes: string[]; compactions: number; keptChars: number; shownTopics: number[]; home: string; dev3Home: string };
	const out = () => output<Out>("context-cleanup");
	/** The share of the 120k window a line's reading is. */
	const percentOf = (line: string) => Math.round(Number(line.match(/ context (?:now ~)?([\d.]+)k of \S+ tokens/)?.[1] ?? Number.NaN) / 1.2);

	it("keeps asking after the context fell under 80 %, over user messages and a new worker, until it reads under 40 %", () => {
		const cleanup = out().lines.coordinator.slice(5);
		expect(percentOf(cleanup[0][0])).toBeGreaterThanOrEqual(80);
		const all = cleanup.flat();
		const done = all.findIndex((line) => line.includes("cleanup done, target 48.0k reached"));
		expect(done).toBeGreaterThan(0);
		expect(percentOf(all[done])).toBeLessThanOrEqual(40);
		expect(all.slice(0, done).every((line) => /cleanup on until (the context|a reply) reads 48\.0k or less/.test(line))).toBe(true);
		expect(all.slice(0, done).filter((line) => percentOf(line) < 80).length).toBeGreaterThan(5);
		expect(all.slice(done + 1).some((line) => line.includes("cleanup"))).toBe(false);
		// One batch per user message: 82 % took four of them, and the third ran in a new worker.
		expect(out().toolResults.map((results) => results.filter((result) => result.startsWith("context_edit: Queued")).length)).toEqual([1, 1, 1, 1, 0]);
	});

	it("does it with edits alone: no compaction, every turn settled, the user's history whole", () => {
		expect(out().compactions).toBe(0);
		expect(out().outcomes).toEqual(Array.from({ length: 5 }, () => "settled"));
		expect(out().keptChars).toBeGreaterThan(350_000);
		expect(out().shownTopics).toEqual([1, 2, 3, 4]);
		expect(out().dev3Home.startsWith(out().home)).toBe(true);
	});

	it("says nothing to the conversation beside it at about 55 %", () => {
		const lines = out().lines.ordinary.flat();
		expect(Math.max(...lines.map(percentOf).filter(Number.isFinite))).toBeGreaterThan(54);
		expect(lines.some((line) => line.includes("cleanup") || line.includes("soft limit"))).toBe(false);
	});

	it("carries no pile of old lines past a cleanup's batch", () => {
		expect(Math.max(...out().sent.map((meters) => meters.length))).toBeLessThan(20);
		expect(out().sent[out().sent.length - 1].length).toBeLessThan(12);
	});

	it("resends every line without an edit in between byte for byte", () => {
		const calls = out().sent;
		calls.slice(1, 11).forEach((meters, index) => expect(meters.slice(0, calls[index].length)).toEqual(calls[index]));
	});
});

describe("what the agent is told right after its own edits", () => {
	type Call = { line: string; measured: number | null };
	type Out = { turns: { outcome: string; tools: string[]; calls: Call[] }[]; requestsOfCleanup: number; extends: boolean[]; keptInHistory: string[]; lastRequestKeepsRule: boolean; compactions: number; home: string; dev3Home: string };
	const out = () => output<Out>("context-projection");
	const value = (text: string) => Number(text.replace("k", "")) * (text.endsWith("k") ? 1_000 : 1);
	const PROJECTED = /context now ~(\S+) of \S+ tokens, estimated after your edits ±(\S+) · ~\S+ free · last confirmed, before them: (\S+)/;
	const calls = () => out().turns.flatMap((turn) => turn.calls);
	const projected = (call: Call) => {
		const [, now, margin, before] = PROJECTED.exec(call.line) ?? [];
		return { now: value(now), margin: value(margin), before: value(before) };
	};

	it("says it in the very request that carries the tool result, within its error of what the provider then counts", () => {
		const told = calls().filter((call) => call.measured !== null && PROJECTED.test(call.line));
		// One batch, two edits in one message, a topic fold with a kept message, an edit in a new worker, a dropped image.
		expect(told).toHaveLength(5);
		for (const call of told) {
			const { now, margin, before } = projected(call);
			// 50 for the line's own rounding.
			expect(Math.abs(now - (call.measured as number))).toBeLessThanOrEqual(margin + 50);
			expect(margin).toBeLessThanOrEqual(2_000);
			// What the line said before: the reading that predates the edits.
			expect(before - (call.measured as number)).toBeGreaterThan(margin);
		}
	});

	it("names the distance to the target at once, and ends the cleanup only on the confirmed reading", () => {
		const lines = out().turns[3].calls.map((call) => call.line);
		expect(lines[2]).toMatch(/cleanup on until a reply reads 25\.9k or less: ~\S+k to go by this estimate: before more work, /);
		expect(lines[3]).toMatch(/· context \S+ of \S+ tokens .*cleanup on until the context reads 25\.9k or less, \S+ to go/);
		expect(out().turns[4].calls[1].line).toContain("reached by this estimate, the next reply confirms it");
		expect(calls().filter((call) => call.line.includes("cleanup done"))).toHaveLength(1);
		// Beside a projection or not, it is the confirmed reading on that line which ended it.
		const done = calls().find((call) => call.line.includes("cleanup done"))?.line ?? "";
		expect(value(/(?:last confirmed, before them:|· context(?! now)) (\S+) /.exec(done)?.[1] ?? "x")).toBeLessThanOrEqual(25_900);
	});

	it("says nothing new for a refused edit, and the same again when the request is retried", () => {
		expect(out().turns[3].tools[3]).toMatch(/^context_edit: Nothing was edited/);
		expect(PROJECTED.test(out().turns[3].calls[5].line)).toBe(false);
		const failed = calls().findIndex((call) => call.measured === null);
		expect(PROJECTED.exec(calls()[failed].line)?.[0]).toBeDefined();
		expect(PROJECTED.exec(calls()[failed].line)?.[0]).toBe(PROJECTED.exec(calls()[failed + 1].line)?.[0]);
	});

	it("commits two edits of one message together: one new line, both in it", () => {
		const { tools, calls: sent } = out().turns[3];
		expect(tools.slice(5, 7)).toEqual([expect.stringMatching(/^context_edit: Queued 1 edit /), expect.stringMatching(/^context_edit: Queued 1 edit /)]);
		const { now, before } = projected(sent[6]);
		// The code file alone is under 10k; with the pasted block it is more.
		expect(before - now).toBeGreaterThan(10_000);
	});

	it("costs no request of its own, and breaks the cached prefix only where an edit does", () => {
		expect(out().requestsOfCleanup).toBe(9);
		const all = calls();
		// The retry resends the request whose edit already broke it.
		const broken = all.flatMap((call, index) => (PROJECTED.test(call.line) && all[index - 1].measured !== null ? [index] : []));
		expect(out().extends.flatMap((kept, index) => (kept ? [] : [index + 1]))).toEqual(broken);
	});

	it("keeps the history and the kept rule whole, compacts nothing, and stays in its own home", () => {
		expect(out().turns.map((turn) => turn.outcome)).toEqual(Array.from({ length: 6 }, () => "settled"));
		expect(out().keptInHistory).toEqual(["notes.md", "code.ts", "russian.txt", "log.txt"]);
		expect(out().lastRequestKeepsRule).toBe(true);
		expect(out().compactions).toBe(0);
		expect(out().dev3Home.startsWith(out().home)).toBe(true);
	});

	it("breaks context_list down by the same count: the rows and the rest add up to the provider's own reading", () => {
		const lists = out().turns.flatMap((turn) => turn.tools).filter((text) => text.startsWith("context_list"));
		expect(lists).toHaveLength(3);
		for (const list of lists) {
			const confirmed = value(/^= (\S+) confirmed;/m.exec(list)?.[1] ?? "");
			const rows = [...list.matchAll(/^~(\S+) (?:system|tool|dev3|meter|board|user|folded|compaction|replies|thinking|images)[^·\n]* · (?:fixed|clearable)/gm)].map((row) => value(row[1]));
			const rest = value(/^(\S+) unassigned:/m.exec(list)?.[1] ?? "");
			expect(rows.length).toBeGreaterThanOrEqual(6);
			expect(Math.abs(rows.reduce((sum, row) => sum + row, rest) - confirmed)).toBeLessThan(100 * rows.length);
			// Of the rest, 1,500 are the overhead this provider adds and no client sees.
			expect(Math.abs(rest - MEASURED_OVERHEAD_TOKENS) / confirmed).toBeLessThan(0.12);
		}
		// The list is the next request's reply: its reading is the one the following line calls confirmed.
		expect(lists[0]).toMatch(/^~\S+ tool schemas · fixed$/m);
	});
});

describe("old meter lines leave with an edit", () => {
	type Call = { raw: string[]; measured: number | null };
	type Stamp = { text: string; now?: { tokens: number; margin: number }; cut?: { from: string; tokens: number } };
	type Out = { quoted: string; turns: { name: string; outcome: string; tools: string[]; calls: Call[] }[]; stamps: Stamp[]; storedBig: string[]; count: number[][]; usage: { contextFreed: number }; home: string; dev3Home: string };
	const out = () => output<Out>("meter-cut");
	const text = (raw: string) => {
		const { content } = JSON.parse(raw) as { content?: string | { text?: string }[] };
		return typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");
	};
	const isLine = (raw: string) => JSON.parse(raw).role === "user" && text(raw).startsWith("[dev3 meter]") && text(raw) !== out().quoted;
	const calls = () => out().turns.flatMap((turn) => turn.calls);
	const newest = <T,>(items: readonly T[]) => items[items.length - 1];
	const turn = (name: string) => out().turns.find((each) => each.name === name) as Out["turns"][number];
	/** A turn's call, and the one sent before it. */
	const around = (name: string, index: number) => {
		const at = calls().indexOf(turn(name).calls[index]);
		return { before: calls()[at - 1].raw.slice(0, -1), after: calls()[at].raw, fresh: newest(calls()[at - 1].raw) };
	};
	const firstChange = (before: string[], after: string[]) => before.findIndex((message, at) => after[at] !== message);
	// The calls that first carry a committed batch: two edits at once, a topic fold with a kept message, an edit before a failed request.
	const EDITED = [["grouped", 1], ["fold", 2], ["retried", 1]] as const;

	it("breaks the prefix on those three calls alone: not for work, reads, a refused edit, a restart or a retry", () => {
		const all = calls();
		const broken = all.flatMap((call, index) => (index > 0 && !all[index - 1].raw.slice(0, -1).every((message, at) => call.raw[at] === message) ? [index] : []));
		expect(broken).toEqual(EDITED.map(([name, index]) => all.indexOf(turn(name).calls[index])));
		expect(out().turns.map((each) => each.outcome)).toEqual(out().turns.map(() => "settled"));
		expect(turn("reads").tools[1]).toMatch(/^context_edit: Nothing was edited/);
	});

	it("breaks it where the edit does and not one message earlier, and keeps every line before that", () => {
		const { before, after } = around("grouped", 1);
		const at = firstChange(before, after);
		expect(text(before[at])).toContain("FIRST-BIG 1:");
		expect(text(after[at])).toBe("FIRST-BIG: read");
		expect(before.slice(0, at).filter(isLine)).toHaveLength(9);
		const fold = around("fold", 2);
		const from = firstChange(fold.before, fold.after);
		expect(text(fold.before[from])).toBe(out().quoted);
		expect(text(fold.after[from])).toContain(`[User message`);
		expect(text(fold.after[from])).toContain(out().quoted);
	});

	it("takes out harness lines alone: after the edit the rest is there, in order, byte for byte", () => {
		for (const [name, index] of [["grouped", 1], ["retried", 1]] as const) {
			const { before, after, fresh } = around(name, index);
			const at = firstChange(before, after);
			const kept = [...before.slice(at), fresh].filter((message) => !isLine(message));
			const now = after.slice(at, at + kept.length);
			// The edited results are the only ones that differ.
			const differ = kept.flatMap((message, each) => (now[each] === message ? [] : [text(message).slice(0, 9)]));
			expect(differ).toEqual(name === "grouped" ? ["FIRST-BIG", "SECOND-BI"] : ["THIRD-BIG"]);
			expect(after.slice(at).filter(isLine)).toEqual([newest(after)]);
		}
		// The user's and the tool's quotes of a line, and the board event, are nobody's meter.
		for (const { raw } of calls().slice(calls().indexOf(turn("reads").calls[0]))) {
			expect(raw.some((message) => text(message).includes("<dev3-board>a board event</dev3-board> and a quote: [dev3 meter]"))).toBe(true);
			expect(raw.some((message) => text(message).includes(out().quoted) && JSON.parse(message).role === "user")).toBe(true);
		}
		expect(turn("grouped").calls[1].raw.some((message) => JSON.parse(message).role === "tool" && text(message).trim() === out().quoted)).toBe(true);
	});

	it("ends every request with a live line: the projection right after an edit, the time and the style on each", () => {
		for (const { raw } of calls()) expect(text(newest(raw))).toMatch(/^\[dev3 meter\] message \d+ · call \d+ · context .* · time .* · turn \S+ .*reply style Balanced: /);
		for (const [name, index] of EDITED) expect(text(newest(turn(name).calls[index].raw))).toMatch(/context now ~\S+ of 112k tokens, estimated after your edits/);
	});

	it("projects the saving once, within its error of what the provider then counts, and pins the cut once per batch", () => {
		const pinned = out().stamps.filter((stamp) => stamp.cut);
		expect(pinned).toHaveLength(3);
		const measured = [turn("grouped").calls[1], turn("fold").calls[2], turn("retried").calls[2]].map((call) => call.measured as number);
		pinned.forEach((stamp, index) => {
			const now = stamp.now as { tokens: number; margin: number };
			expect(Math.abs(now.tokens - measured[index])).toBeLessThanOrEqual(now.margin);
		});
		// 23 lines of about 75 tokens; the fold takes only the few its topic's own replies did not already take.
		expect(pinned[0].cut?.tokens).toBeGreaterThan(1_500);
		expect(pinned[1].cut?.tokens).toBeLessThan(600);
		expect(out().usage.contextFreed).toBe(0);
	});

	it("tells the date again once the line that said it is gone, and not before", () => {
		const dated = out().stamps.flatMap((stamp, index) => (/^time \d{4}-/.test(stamp.text) ? [index] : []));
		// The first call's line stands before every edit here: it is never cut.
		expect(dated[0]).toBe(0);
		expect(text(newest(calls()).raw.find(isLine) as string)).toMatch(/ · time \d{4}-\d{2}-\d{2} /);
	});

	it("shows in context_list what the lines hold and that an edit takes them, then the smaller rest", () => {
		const rows = out().turns.flatMap((each) => each.tools).filter((tool) => tool.startsWith("context_list")).map((tool) => /^~(\S+) meter lines \(an edit takes the old ones after it along\) · clearable ~(\S+)$/m.exec(tool)?.[1] ?? "");
		const value = (size: string) => Number(size.replace("k", "")) * (size.endsWith("k") ? 1_000 : 1);
		expect(value(rows[0])).toBeGreaterThan(1_800);
		expect(value(rows[1])).toBeLessThan(900);
	});

	it("changes the outgoing request only: the session keeps every original, in its own home", () => {
		expect(out().storedBig).toEqual(["FIRST-BIG", "SECOND-BIG", "THIRD-BIG"]);
		expect(out().dev3Home.startsWith(out().home)).toBe(true);
	});
});

describe("the 80 / 95 defaults at the boundary, on a strict provider", () => {
	type Count = { window: number; input: number; maxTokens: number | null; summary: boolean; refused: boolean; completion: number; finish: string | null };
	type Session = { outcomes: string[]; error: string | null; lastText: string; measured: number; counts: Count[]; compactions: (number | null)[]; meter: string | null; toolResults: number };
	type Out = Record<string, Session> & { points: Record<string, number> };
	const out = () => output<Out>("context-boundary");
	/** `large`: a chat past `LARGE_CHAT` also says so at the start of a turn. */
	const words = (soft: string, at: string, target: string, large = false) =>
		new RegExp(`over the ${soft} soft limit, pi compacts at ${at}: cleanup on until the context reads ${target} or less, \\S+ to go: before more work, one large batch of context_edit/context_fold on stale bulky output and finished topics${large ? ` · ${LARGE_CHAT_WORDS}` : ""}$`);

	it("compacts where pi's 16,384-token reserve floor allows, up to 95 %: 48k of 64k, 111.6k of 128k, 255.6k of 272k, 997.5k of 1.05M", () => {
		expect(out().points).toEqual({ 64: 48_000, 128: 111_616, 272: 255_616, 1050: 997_500 });
	});

	it("does not compact just under that point, and lets the next request through with room for its answer", () => {
		for (const [name, window, meter] of [
			["under272", 272_000, words("218k", "256k", "109k", true)],
			["under128", 128_000, words("102k", "112k", "51.2k")],
			["under64", 64_000, words("44.8k", "48.0k", "22.4k")],
			["under1050", 1_050_000, words("840k", "998k", "420k", true)],
		] as const) {
			const run = out()[name];
			expect(run.outcomes, name).toEqual(["settled", "settled"]);
			expect(run.compactions, name).toEqual([]);
			expect(run.measured, name).toBeLessThan(out().points[String(window / 1_000)]);
			expect(run.counts.some((count) => count.refused), name).toBe(false);
			expect(run.meter, name).toMatch(meter);
		}
		// The answer just under 255.6k of 272k may run to about 12.8k tokens: pi-ai keeps 4,096 of the 16,384 for its estimate.
		const room = out().under272.counts[1].maxTokens ?? 0;
		expect(room).toBeGreaterThan(12_000);
		expect(room).toBeLessThan(13_000);
		expect(out().under1050.counts[1].maxTokens).toBe(32_768);
	});

	it("compacts just past it before the next request, with a summary request the provider accepts", () => {
		for (const name of ["over272", "over128", "over64", "over1050"]) {
			const run = out()[name];
			expect(run.outcomes, name).toEqual(["settled", "settled"]);
			expect(run.compactions, name).toEqual([run.measured]);
			expect(run.counts.some((count) => count.refused), name).toBe(false);
			const summary = run.counts.find((count) => count.summary);
			expect(summary && summary.input + (summary.maxTokens ?? 0), name).toBeLessThanOrEqual(summary?.window ?? 0);
			// The summary, and the first turn's own meter line as it was sent, with the large-chat phrase in the biggest one.
			expect(run.counts[run.counts.length - 1]?.input, name).toBeLessThan(2_300);
			expect(run.meter, name).not.toContain(LARGE_CHAT_WORDS);
		}
	});

	it("respects a per-model override above the default's point: 90 % of 1.05M compacts at 945k", () => {
		const run = out().override1050;
		expect(run.measured).toBeGreaterThan(945_000);
		expect(run.compactions).toEqual([run.measured]);
		expect(run.outcomes).toEqual(["settled", "settled"]);
	});

	it("compacts mid-run when a tool batch jumps past the point, and past the whole window, without ever sending an oversized request", () => {
		for (const name of ["jump272", "pastWindow272"]) {
			const run = out()[name];
			expect(run.outcomes, name).toEqual(["settled", "settled"]);
			expect(run.compactions, name).toHaveLength(1);
			expect(run.counts.some((count) => count.refused), name).toBe(false);
			expect(run.lastText, name).toBe("answered 5 tokens");
		}
		expect(out().jump272.compactions[0]).toBeGreaterThan(255_616);
		// Three ~13k results on 255k: 289k, past the 272k window, summarized before any request carries them.
		expect(out().pastWindow272.compactions[0]).toBeGreaterThan(272_000);
	});

	it("recovers an answer cut by its room with one compaction and a retry", () => {
		const run = out().length272;
		const cut = run.counts[1];
		expect(cut).toMatchObject({ finish: "length", refused: false });
		expect(cut.completion).toBe(cut.maxTokens);
		expect(cut.completion).toBeLessThan(20_000);
		expect(run.compactions).toHaveLength(1);
		expect(run.counts[run.counts.length - 1]).toMatchObject({ finish: "stop", refused: false });
		expect(run.outcomes).toEqual(["settled", "settled"]);
	});

	it("recovers a provider that counts 20k above pi's estimate: one overflow refusal, then compaction and a retry", () => {
		const run = out().overcount272;
		expect(run.counts.filter((count) => count.refused)).toHaveLength(1);
		expect(run.compactions).toHaveLength(1);
		expect(run.counts[run.counts.length - 1]).toMatchObject({ finish: "stop", refused: false });
		expect(run.outcomes).toEqual(["settled", "settled"]);
	});
});

describe("the 95 % default over a many-turn history, with pi's own 20k kept and a Luna listed", () => {
	type Request = { model: string; input: number; maxTokens: number | null; summary: boolean; refused: boolean; finish: string | null };
	type Session = { turns: number; measured: number; historyRefused: number; outcome: string[]; lastText: string; requests: Request[]; compactions: { tokensBefore: number | null; luna: string | null }[]; toolResults: number };
	const out = () => output<Record<string, Session> & { point: number }>("context-boundary-turns");
	const summaries = (run: Session) => run.requests.filter((request) => request.summary);
	const fits = (request: Request) => request.input + (request.maxTokens ?? 0) <= (request.model === "boundary-128k" ? 128_000 : 272_000);
	const sessions = ["under272", "over272", "jump272", "pastWindow272", "overcount272", "over128", "lower272"];

	it("builds every history over many turns without a refusal, and settles every turn", () => {
		for (const name of sessions) {
			const run = out()[name];
			expect(run.turns, name).toBeGreaterThan(5);
			expect(run.historyRefused, name).toBe(0);
			expect(run.outcome, name).toEqual(["settled", "settled"]);
			expect(run.lastText, name).toBe("answered 5 tokens");
			expect(summaries(run).every(fits), name).toBe(true);
		}
	});

	it("keeps 255,616 of 272k exact: no compaction just under it, one right after the turn that passes it", () => {
		expect(out().point).toBe(255_616);
		expect(out().under272.measured).toBeLessThan(255_616);
		expect(out().under272.compactions).toEqual([]);
		expect(out().over272.measured).toBeGreaterThan(255_616);
		expect(out().over272.compactions).toEqual([{ tokensBefore: out().over272.measured, luna: null }]);
		// What pi keeps: the last turn of about 21k, not the whole history.
		const resumed = out().over272.requests[out().over272.requests.length - 1].input;
		expect(resumed).toBeGreaterThan(20_000);
		expect(resumed).toBeLessThan(30_000);
	});

	it("compacts mid-run after a tool batch jumps past the point or the window, never sending an oversized request", () => {
		for (const name of ["jump272", "pastWindow272"]) {
			const run = out()[name];
			expect(run.toolResults, name).toBeGreaterThan(1);
			expect(run.requests.some((request) => request.refused), name).toBe(false);
			expect(run.compactions, name).toHaveLength(1);
		}
		expect(out().jump272.compactions[0].tokensBefore).toBeGreaterThan(255_616);
		expect(out().pastWindow272.compactions[0].tokensBefore).toBeGreaterThan(272_000);
	});

	it("recovers a provider that counts above pi's estimate with one refusal and one compaction", () => {
		expect(out().overcount272.requests.filter((request) => request.refused)).toHaveLength(1);
		expect(out().overcount272.compactions).toHaveLength(1);
	});

	it("sends the summary to Luna when it fits Luna's window, and to the selected model when 255.6k of history does not", () => {
		for (const name of ["over128", "lower272", "overcount272"]) {
			expect(out()[name].compactions.map((entry) => entry.luna), name).toEqual(["gpt-6.20-luna"]);
			expect(summaries(out()[name]).map((request) => request.model), name).toEqual(["gpt-6.20-luna"]);
		}
		for (const name of ["over272", "jump272", "pastWindow272"]) {
			expect(out()[name].compactions.map((entry) => entry.luna), name).toEqual([null]);
			expect(out()[name].requests.some((request) => request.model === "gpt-6.20-luna"), name).toBe(false);
			expect(summaries(out()[name])[0].input, name).toBeGreaterThan(222_274);
		}
	});
});

describe("Luna summaries", () => {
	type Run = { outcome: string; calls: string[][]; saved: unknown[][] };
	const runs = () => output<Record<"manual" | "again" | "fallback" | "abort" | "auto", Run>>("luna-compact");
	const luna = ["gpt-6.10-luna", "summary"];

	it("routes the summary of a /compact to Luna", () => {
		expect(runs().manual).toEqual({ outcome: "settled", calls: [luna], saved: [[true, 25, luna[0]]] });
	});

	it("uses Luna for both parts of a split summary and saves combined usage once", () => {
		expect(runs().again).toEqual({ outcome: "settled", calls: [luna, luna], saved: [[true, 25, luna[0]], [true, 50, luna[0]]] });
	});

	it("falls back through pi after one rejected request, preserving the previous checkpoint", () => {
		const regular = ["fake-chunks", "summary"];
		expect(runs().fallback).toEqual({ outcome: "settled", calls: [luna, regular, regular], saved: [[true, 25, luna[0]], [false, 50, null]] });
	});

	it("carries the file list from a Luna checkpoint through a later default compaction", () => {
		expect(output<{ files: string[][] }>("luna-compact").files).toEqual([["chunks.txt"], ["chunks.txt"]]);
	});

	it("never falls back or appends a checkpoint after cancellation", () => {
		expect(runs().abort).toEqual({ outcome: "aborted", calls: [luna], saved: [] });
	});

	it("uses Luna at the automatic threshold, leaving the tool loop on its own model", () => {
		const read = ["fake-read-big", "work"];
		expect(runs().auto).toEqual({ outcome: "settled", calls: [read, luna, read], saved: [[true, 25, luna[0]]] });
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

	it("repeats the words on every call of a turn that stays above the limit, and keeps each earlier line as sent", () => {
		const { repeatMeters } = output<Out>("context-limits");
		const words = / · over the 10 soft limit, pi compacts at 75: cleanup on until the context reads 5 or less, \d+ to go: /;
		const calls = repeatMeters.flat();
		calls.slice(1).forEach((meters, index) => expect(meters.slice(0, calls[index].length)).toEqual(calls[index]));
		const last = calls[calls.length - 1] as string[];
		// Only the session's first line, with no reply yet, carries none.
		expect(last.map((line) => words.test(line))).toEqual(last.map((_, at) => at > 0));
		expect(last.filter((line) => line.includes(" · call 2 · ") && words.test(line)).length).toBeGreaterThan(1);
	});

	it("keeps every earlier meter line byte-identical: the words are a function of the lines before them", () => {
		const { softMeters } = output<Out>("context-limits");
		const calls = softMeters.flat();
		calls.slice(1).forEach((meters, index) => expect(meters.slice(0, calls[index].length)).toEqual(calls[index]));
	});

	it("adds nothing else: under the default limits the same readings carry no words", () => {
		const { softMeters, plainMeters } = output<Out>("context-limits");
		const plain = plainMeters.flat().pop() as string[];
		expect(plain.some((line) => line.includes("soft limit"))).toBe(false);
		expect((softMeters.flat().pop() as string[]).slice(0, plain.length).map((line) => line.replace(WORDS, "").replace(BELOW, ""))).toEqual(plain);
	});

	it("rewrites no line already sent when the limits change mid-session: only the next turn's lines use them", () => {
		const { changed } = output<Out>("context-limits");
		const calls = changed.meters.flat();
		calls.slice(1).forEach((meters, index) => expect(meters.slice(0, calls[index].length)).toEqual(calls[index]));
		// The 20 % words from the first turns stay in the third turn's request, under the default limits.
		expect((calls[calls.length - 1] as string[]).filter((line) => WORDS.test(line)).length).toBeGreaterThan(0);
		// One entry per change, the first with what came before it; unchanged limits add none.
		expect(changed.records).toEqual([
			{ soft: 0.2, compactsAt: 0.75, points: { full: 75, soft: 20, target: 10, compactsAt: 75 }, repeat: true, words: 8, before: { soft: 0.2, compactsAt: 0.75 } },
			{ soft: 0.7, compactsAt: 0.75, points: { full: 75, soft: 70, target: 35, compactsAt: 75 }, repeat: true, words: 8 },
		]);
		expect(changed.softRecords).toBe(1);
		// Under the defaults the lines before the first entry keep the old 60 % default they were written with.
		expect(changed.plainRecords).toEqual([{ soft: 0.7, compactsAt: 0.75, points: { full: 75, soft: 70, target: 35, compactsAt: 75 }, repeat: true, words: 8, before: { soft: 0.6, compactsAt: 0.75 } }]);
		expect(changed.users).toEqual(["one", "two", "three"]);
	});

	it("tells the agent the size its limits leave it, from the next turn after a change", () => {
		const { budget } = output<Out>("context-limits");
		const totals = (meters: string[]) => meters.map((line) => / of (\S+) tokens$/.exec(line)?.[1]);
		// Compaction at 60k of the 128k window, then moved to 90k: a line already sent keeps its total.
		expect(budget.changed.map(totals)).toEqual([["60.0k", "60.0k"], ["60.0k", "60.0k", "90.0k", "90.0k"]]);
		// Limits above the window act as far as the window lets them, as dev3's own do without any.
		expect([budget.above, budget.none].map((turns) => turns.map(totals))).toEqual([[["112k", "112k"]], [["112k", "112k"]]]);
	});

	it("pins GPT Astra's token limits as a share of a window large enough for them: they beat the account's values, an override beats them", () => {
		const { astra } = output<Out>("context-limits");
		const only = (records: unknown[]) => {
			expect(records).toHaveLength(1);
			return records[0] as { soft: number; compactsAt: number; before?: { soft: number; compactsAt: number } };
		};
		// 1.05M: warns at 220k, compacts at 300k. What came before is the old default, without family limits.
		const wide = only(astra.wide);
		expect(wide.soft * 1_050_000).toBeCloseTo(220_000, -1);
		expect(wide.compactsAt * 1_050_000).toBeCloseTo(300_000, -1);
		expect(wide.before).toEqual({ soft: 0.6, compactsAt: 0.85 });
		// 272k: no family default (review 2697 N2), so 80/95 with pi's reserve floor (94 %), or the account's values.
		expect(only(astra.mini)).toEqual({ soft: 0.8, compactsAt: 1 - 16_384 / 272_000, points: { full: 255_616, soft: 217_600, target: 108_800, compactsAt: 255_616 }, repeat: true, words: 8, before: { soft: 0.6, compactsAt: 0.85 } });
		expect(only(astra.miniAccount)).toMatchObject({ soft: 0.5, compactsAt: 0.6 });
		expect(only(astra.account).soft * 1_050_000).toBeCloseTo(220_000, -1);
		expect(only(astra.override)).toMatchObject({ soft: 0.3, compactsAt: 0.4 });
	});

	it("records each window's limits as one conversation moves between 272k and 1.05M, and resends each model the lines it saw unchanged", () => {
		const { astra, astraSwitchMeters } = output<Out>("context-limits");
		const [mini, wide, ...back] = astra.switch as { soft: number; compactsAt: number; before?: unknown }[];
		expect(mini).toEqual({ soft: 0.8, compactsAt: 1 - 16_384 / 272_000, points: { full: 255_616, soft: 217_600, target: 108_800, compactsAt: 255_616 }, repeat: true, words: 8, before: { soft: 0.6, compactsAt: 0.85 } });
		expect(wide.soft * 1_050_000).toBeCloseTo(220_000, -1);
		expect(wide.compactsAt * 1_050_000).toBeCloseTo(300_000, -1);
		expect(back).toEqual([{ soft: 0.8, compactsAt: 1 - 16_384 / 272_000, points: { full: 255_616, soft: 217_600, target: 108_800, compactsAt: 255_616 }, repeat: true, words: 8 }, wide]);
		// Lines render against the window in use, so each model's own requests extend each other; its cache is its own.
		for (const turns of [[0, 2], [1, 3]]) {
			const calls = turns.flatMap((index) => astraSwitchMeters[index]);
			expect(calls.length).toBeGreaterThan(2);
			calls.slice(1).forEach((meters, index) => expect(meters.slice(0, calls[index].length)).toEqual(calls[index]));
		}
	});

	it("has pi compact past the hard limit, and not under it", () => {
		const { hard, roomy } = output<Out>("context-limits");
		expect(hard.outcomes).toEqual(["settled", "settled"]);
		expect(hard.compactions).toBeGreaterThan(0);
		expect(roomy).toEqual({ outcomes: ["settled", "settled"], compactions: 0 });
	});

	it("lets pi's own compaction mid-run go on by itself", () => {
		const { midRun } = output<Out>("context-limits");
		expect(midRun.outcome).toBe("settled");
		expect(midRun.order.slice(-3)).toEqual(["toolResult", "compaction", "assistant"]);
		expect(midRun.lastText).toMatch(/^done after/);
	});

});

describe("only pi and the user compact: the agent has no tool for it", () => {
	type Observed = { outcome: string; lastText: string; activeTools: string[]; toolResults: string[]; requests: { tools: string[]; schema: string; system: string; meters: string[]; raw: string[] }[] };
	type Out = Record<"fresh" | "old" | "resumed" | "oldInPlace" | "resumedInPlace" | "manual" | "after", Observed> & {
		auto: Observed[];
		freshCompactions: number;
		removed: string[];
		compactions: { old: number; auto: number };
		customs: string[];
		shownCompactCall: boolean;
		home: string;
		dev3Home: string;
	};
	const out = () => output<Out>("no-agent-compact");
	const CONTEXT_TOOLS = ["context_list", "context_edit", "context_fold", "context_read"];
	const working = (turn: Observed) => turn.requests.filter((request) => request.tools.length > 0);
	/** What a request offers and says beside the conversation: no compact tool, and only pi's or the user's own compaction. */
	const expectNotOffered = (turn: Observed) => {
		expect(working(turn).length).toBeGreaterThan(0);
		expect(turn.activeTools).not.toContain("compact");
		for (const request of working(turn)) {
			expect(request.tools).toEqual(expect.arrayContaining(CONTEXT_TOOLS));
			expect(request.tools).not.toContain("compact");
			expect(request.schema.match(/\S*compact\S*/gi)?.map((word) => word.replace(/["}].*$/, ""))).toEqual(["/compact."]);
			expect((request.meters[request.meters.length - 1] ?? "").replace(/pi compacts/g, "")).not.toContain("compact");
		}
	};

	it("offers a new chat the four context tools and no compact, in the schema, the system prompt and the meter", () => {
		expectNotOffered(out().fresh);
		for (const request of out().fresh.requests) expect(request.system).not.toContain("- compact:");
	});

	it("answers a compact call made out of habit with an error, compacts nothing, and lets the agent work on", () => {
		expect(out().fresh).toMatchObject({ outcome: "settled", lastText: "done", toolResults: ["compact (error): Tool compact not found", "bash: went-on\n"] });
		expect(out().freshCompactions).toBe(0);
	});

	it("takes the tool from a chat an older build left with it, and keeps that chat's history for the user", () => {
		const { old, resumed, removed, shownCompactCall } = out();
		expect(old.activeTools).toContain("compact");
		expect(old.requests[0].system).toContain("- compact:");
		expectNotOffered(resumed);
		expect(resumed).toMatchObject({ outcome: "settled", lastText: "done" });
		expect(resumed.requests[0].system).not.toContain("- compact:");
		expect(removed).toEqual(["compact"]);
		expect(shownCompactCall).toBe(true);
		// Its cleanup words go on, without the compact they used to name.
		expect(resumed.requests[0].meters[3]).toMatch(/ · over the 20 soft limit, pi compacts at 75: cleanup on until .* finished topics · reply style Rich: /);
	});

	it("keeps the sent prefix byte for byte where a model takes the new prompt in place, and tells it the new tool list after it", () => {
		const { oldInPlace, resumedInPlace } = out();
		expectNotOffered(resumedInPlace);
		const sent = oldInPlace.requests[oldInPlace.requests.length - 1].raw;
		const now = resumedInPlace.requests[0].raw;
		expect(now.slice(0, sent.length)).toEqual(sent);
		const updates = now.slice(sent.length).filter((message) => message.startsWith('{"role":"system"'));
		expect(updates).toHaveLength(1);
		expect(updates[0]).toContain("- context_fold:");
		expect(updates[0]).not.toContain("- compact:");
	});

	it("still runs the user's /compact with its instructions, and goes on after it with the response style sent again", () => {
		const { manual, after, compactions, customs } = out();
		expect(manual.outcome).toBe("settled");
		expect(manual.requests.length).toBeGreaterThan(0);
		for (const request of manual.requests) expect(request.raw.join("")).toContain("keep the plan");
		expect(compactions.old).toBe(1);
		expectNotOffered(after);
		expect(after).toMatchObject({ outcome: "settled", lastText: "done" });
		expect(after.requests[0].raw.join("")).toContain("Summary: the user asked twice");
		expect(customs).toEqual(["dev3.response-style", "dev3.response-style"]);
	});

	it("still has pi compact by itself past the hard limit, and the next turn goes on from the summary", () => {
		const { auto, compactions } = out();
		expect(compactions.auto).toBe(2);
		for (const turn of auto) {
			expect(turn.outcome).toBe("settled");
			expectNotOffered(turn);
		}
		expect(working(auto[1])[0].raw.join("")).toContain("Summary: the user asked twice");
	});

	it("ran on scratch roots only", () => {
		expect(out().home.startsWith(tmpdir())).toBe(true);
		expect(out().dev3Home.startsWith(out().home)).toBe(true);
	});
});
