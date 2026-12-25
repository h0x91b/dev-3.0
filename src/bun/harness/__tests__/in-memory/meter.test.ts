import { describe, expect, it } from "vitest";
import { scenariosInMemory } from "../fixtures/in-memory";
import { HARNESS_PROGRESS_RULES } from "../../../../shared/harness-progress";
import { HARNESS_RESPONSE_STYLES, responseStyleInstruction, responseStyleReminder } from "../../../../shared/harness-response-style";
import type { HarnessResponseStyle } from "../../../../shared/harness-response-style";
import { PROFILE_CHECK_REMINDER, PROFILE_GONE_REMINDER, PROFILE_RATE_REMINDER } from "../../../../shared/user-profile";

const output = scenariosInMemory(["meter-edges", "response-style", "style-meter", "profile-check", "meter-clock", "meter-subscription", "working-updates"]);

describe("the meter and the style line in the model's requests", () => {
	it("keeps requests append-only through a retried priced failure and a compaction, and knows no context right after one (review 2662 D1, D2)", () => {
		type Calls = { outcome: string; requests: { raw: string[]; meter: string }[] };
		const out = output<{ retried: Calls; recovery: { dropped: number; failed: number; freedTokens: number }; compacted: Calls; after: Calls; contextEdits: number; compactions: number }>("meter-edges");
		expect(out.contextEdits).toBe(1);
		expect(out.recovery).toEqual({ dropped: 0, failed: 1, freedTokens: 0 });
		expect(out.compactions).toBe(2);
		// Up to its fresh meter, every call starts with the whole call before it.
		const extend = (calls: { raw: string[] }[]) => calls.slice(1).map((call, index) => calls[index].raw.slice(0, -1).every((message, at) => call.raw[at] === message));
		expect(out.retried).toMatchObject({ outcome: "settled", providerCalls: 3, toolStarts: 1, toolEnds: 1, retries: 1 });
		expect(extend(out.retried.requests)).toEqual([true, true]);
		// A retry is the same call again: its line reads the same but for the time.
		expect(out.retried.requests.map((r) => r.meter)).toEqual([
			"[dev3 meter] message 1 · call 1 · context unknown of 128k tokens",
			"[dev3 meter] message 1 · call 2 · context 15 of 128k tokens (0%)",
			"[dev3 meter] message 1 · call 2 · context 15 of 128k tokens (0%)",
		]);
		// pi compacts before turn three and again after it: the replies it keeps measured the old context.
		expect(out.compacted.requests.map((r) => r.meter)).toEqual(["[dev3 meter] message 3 · call 1 · context unknown of 128k tokens"]);
		expect(extend(out.after.requests)).toEqual([true]);
		expect(out.after.requests.map((r) => r.meter)).toEqual([
			"[dev3 meter] message 4 · call 1 · context unknown of 128k tokens",
			"[dev3 meter] message 4 · call 2 · context 15 of 128k tokens (0%)",
		]);
	});

	it("sends the response style as one appended message: per conversation, on a change, and after a compaction", () => {
		const out = output<{
			first: string[][];
			same: string[][];
			changed: string[][];
			compacted: string[][];
			stored: string[];
			users: string[];
			midRun: { outcome: string; lastText: string; replies: number; lastCall: string[]; order: string[] };
		}>("response-style");
		const styleMessages = (raw: string[]) => raw.filter((text) => text.includes("[dev3] Response style:"));
		const callOf = (calls: string[][]) => calls[calls.length - 1];
		// Turn one: the prompt, then the style, then the meter.
		expect(styleMessages(callOf(out.first))).toHaveLength(1);
		expect(styleMessages(callOf(out.first))[0]).toContain("Response style: Balanced");
		// Turn two, same level: nothing new, and the call extends turn one's up to its meter.
		const extends_ = (before: string[], after: string[]) => before.slice(0, -1).every((message, at) => after[at] === message);
		expect(styleMessages(callOf(out.same))).toHaveLength(1);
		expect(extends_(callOf(out.first), callOf(out.same))).toBe(true);
		// Turn three, Rich: one more message, appended; everything before it byte-identical.
		expect(styleMessages(callOf(out.changed)).map((text) => text.includes("Response style: Rich"))).toEqual([false, true]);
		expect(extends_(callOf(out.same), callOf(out.changed))).toBe(true);
		// Turn four compacts first: the style is sent again, since the summary replaced the message.
		expect(styleMessages(callOf(out.compacted)).some((text) => text.includes("Response style: Rich"))).toBe(true);
		const inJson = (level: HarnessResponseStyle) => JSON.stringify(responseStyleInstruction(level)).slice(1, -1);
		// The chart rule reaches the provider word for word, and comes back whole after the compaction.
		expect(styleMessages(callOf(out.first))[0]).toContain(inJson("balanced"));
		expect(styleMessages(callOf(out.compacted)).filter((text) => text.includes(inJson("rich")))).toHaveLength(1);
		expect(out.stored).toEqual(["balanced", "rich", "rich"]);
		// Never shown as something the user typed.
		expect(out.users).toEqual(["one", "two", "three", "four"]);
		// It says it is a preference, not a request to answer.
		expect(styleMessages(callOf(out.first))[0]).toContain("not a request");
	});

	it("ends the meter of every call with the picked style, and re-sends every line already sent byte for byte", () => {
		type Call = { raw: string[]; meters: string[] };
		const out = output<{
			chats: Record<string, Call[][]>;
			parallel: Record<"rich" | "minimal", string[][]>;
			parallelOutcomes: string[];
			spawned: { model: string; meters: string[] }[];
			compactions: number;
			pinned: string[];
			fullStyles: string[];
			shown: string;
		}>("style-meter");
		const { minimal, balanced, rich } = Object.fromEntries(HARNESS_RESPONSE_STYLES.map((level) => [level, responseStyleReminder(level)])) as Record<HarnessResponseStyle, string>;
		const styleOf = (line: string) => [minimal, balanced, rich].find((words) => line.endsWith(` · ${words}`)) ?? null;
		const fresh = (turns: Call[][]) => turns.map((calls) => calls.map((call) => styleOf(call.meters[call.meters.length - 1])));
		// The first call and the one after the tool result alike; the setting of each turn, a new worker included.
		expect(fresh(out.chats.main).slice(0, 5)).toEqual([[balanced, balanced], [balanced, balanced], [rich, rich], [minimal, minimal], [minimal, minimal]]);
		expect(out.chats.main[4][1].meters.map(styleOf)).toEqual([balanced, balanced, balanced, balanced, rich, rich, minimal, minimal, minimal, minimal]);
		// Until the compaction each call is the whole one before it plus more, its fresh meter included, so the cache holds.
		const extended = (calls: Call[]) => calls.slice(1).map((call, index) => calls[index].raw.every((message, at) => call.raw[at] === message));
		expect(extended(out.chats.main.slice(0, 5).flat())).toEqual(Array(9).fill(true));
		// Pinned once per change, beside the full message, which is not repeated.
		expect(out.compactions).toBe(1);
		expect(out.pinned).toEqual([balanced, rich, minimal, rich]);
		expect(out.fullStyles).toEqual(["balanced", "rich", "minimal", "rich"]);
		expect(fresh(out.chats.main).slice(-1)).toEqual([[rich, rich]]);
		// A chat from before the reminder: its lines stay as they were sent, only new ones carry it.
		expect(out.chats.old[1][1].meters.map(styleOf)).toEqual([null, null, balanced, balanced]);
		expect(extended(out.chats.old.flat())).toEqual([true, true, true]);
		expect(out.parallelOutcomes).toEqual(["settled", "settled"]);
		expect(out.parallel.rich.map((meters) => meters.map(styleOf))).toEqual([[rich], [rich, rich]]);
		expect(out.parallel.minimal.map((meters) => meters.map(styleOf))).toEqual([[minimal], [minimal, minimal]]);
		// A fold cuts the prefix once, where it takes messages out; every other call extends the one before it.
		const fold = out.chats.fold.flat();
		expect(extended(fold).filter((held) => !held)).toHaveLength(1);
		expect(new Set(fold.flatMap((call) => call.meters.map(styleOf)))).toEqual(new Set([rich]));
		// The parent has it, its subagent does not.
		expect(new Set(out.spawned.filter((call) => call.model === "fake-subagent").flatMap((call) => call.meters.map(styleOf)))).toEqual(new Set([rich]));
		expect(out.spawned.filter((call) => call.model === "fake-text").flatMap((call) => call.meters.map(styleOf))).toEqual([null]);
		expect(out.shown).not.toContain("reply style");
	});

	it("asks for the user profile check on every call while there is a profile, beside the style and with the current profile in the system prompt", () => {
		type Call = { model: string; raw: string[]; meters: string[] };
		const out = output<{ chats: Record<string, { profile: string; calls: Call[] }[]>; compactions: number; pinned: string[]; shown: string }>("profile-check");
		const { balanced, rich } = Object.fromEntries(HARNESS_RESPONSE_STYLES.map((level) => [level, responseStyleReminder(level)])) as Record<HarnessResponseStyle, string>;
		// The scenario's profile holds one topic at most, so a call that may record is asked to look for more.
		const both = `${PROFILE_CHECK_REMINDER} · ${PROFILE_RATE_REMINDER}`;
		const said = (line: string) => (line.endsWith(` · ${both}`) ? "both" : line.endsWith(` · ${PROFILE_RATE_REMINDER}`) ? "rate" : line.endsWith(` · ${PROFILE_CHECK_REMINDER}`) ? "check" : line.endsWith(` · ${PROFILE_GONE_REMINDER}`) ? "gone" : null);
		const fresh = (chat: string) => out.chats[chat].map(({ calls }) => calls.map((call) => said(call.meters[call.meters.length - 1])));
		const system = (call: Call) => call.raw.map((raw) => JSON.parse(raw) as { role: string; content: string }).filter(({ role }) => role === "system" || role === "developer").map(({ content }) => content);
		// Empty; filled; an override in the prompt; a changed level; off; on again in a new worker; a compaction; the turn after it.
		// The second call of each turn follows a tool result.
		expect(fresh("main")).toEqual([["rate", "rate"], ["both", "both"], ["both", "both"], ["both", "both"], ["gone", "gone"], ["both", "both"], [], ["both", "both"]]);
		expect(out.compactions).toBe(1);
		// Pinned beside the style, and only when the words change: a changed level pins nothing.
		expect(out.pinned).toEqual([`${balanced} · ${PROFILE_RATE_REMINDER}`, `${balanced} · ${both}`, `${rich} · ${both}`, `${rich} · ${PROFILE_GONE_REMINDER}`, `${rich} · ${both}`]);
		// The system prompt holds that turn's profile once and no older one; the meter holds none of it.
		for (const chat of ["main", "foreign", "fold"]) {
			for (const { profile, calls } of out.chats[chat]) {
				for (const call of calls) {
					expect(system(call)).toHaveLength(1);
					expect(system(call)[0].split("(dev3 user profile)")).toHaveLength(profile ? 2 : 1);
					if (profile) expect(system(call)[0]).toContain(profile);
					expect(call.meters.join("\n")).not.toMatch(/databases|PRIVATE-NOTE|newcomer|expert/);
				}
			}
		}
		const [empty, filled, overridden, changed, off] = out.chats.main.map(({ calls }) => system(calls[0] ?? { model: "", raw: [], meters: [] })[0]);
		expect(empty).toContain("Nothing recorded yet.");
		expect(empty).not.toContain("silently check it");
		expect(filled).toContain("Comparisons: as a table, even where another rule suggests a chart.\nTheir own note: PRIVATE-NOTE\nexpert: databases");
		// A new style or an override leaves the system prompt's bytes alone; the user's words arrive as typed.
		expect(overridden).toBe(filled);
		expect(out.chats.main[2].calls[0].raw.some((raw) => JSON.parse(raw).role === "user" && raw.includes("Draw the comparison as a bar chart this time."))).toBe(true);
		expect(changed).toContain("newcomer: databases");
		expect(off).not.toMatch(/databases|PRIVATE-NOTE|silently check it/);
		// Without system messages, every call up to the compaction is the whole one before it plus more: no line is rewritten.
		const talk = (call: Call) => call.raw.filter((raw) => !["system", "developer"].includes(JSON.parse(raw).role));
		const extended = (calls: Call[], read: (call: Call) => string[]) => calls.slice(1).map((call, index) => read(calls[index]).every((message, at) => read(call)[at] === message));
		expect(extended(out.chats.main.slice(0, 6).flatMap(({ calls }) => calls), talk)).toEqual(Array(11).fill(true));
		// A topic fold cuts the prefix once, where it takes messages out, and the next line still asks.
		const fold = out.chats.fold.flatMap(({ calls }) => calls);
		expect(extended(fold, (call) => call.raw).filter((held) => !held)).toHaveLength(1);
		expect(new Set(fold.flatMap((call) => call.meters.map(said)))).toEqual(new Set(["both"]));
		// Someone else's code: the check, without the private note. A subagent answers its parent: neither.
		expect(fresh("foreign")).toEqual([["check", "check"]]);
		expect(system(out.chats.foreign[0].calls[0])[0]).not.toContain("PRIVATE-NOTE");
		const child = out.chats.parent[0].calls.filter((call) => call.model === "fake-text");
		expect(child.flatMap((call) => call.meters.map(said))).toEqual([null]);
		expect(system(child[0])[0]).not.toContain("silently check it");
		expect(out.shown).not.toContain("check the current user profile");
	});

	it("appends a changed profile where the model takes system updates in place, and leaves no version of it once it is off", () => {
		type Call = { raw: string[]; meters: string[] };
		const turns = output<{ chats: Record<string, { calls: Call[] }[]> }>("profile-check").chats.inplace;
		const calls = turns.flatMap((turn) => turn.calls);
		// A changed profile rewrites nothing already sent, the system prompt included: the cache holds, and the old one stays above.
		const on = turns.slice(0, 2).flatMap((turn) => turn.calls);
		on.slice(1).forEach((call, index) => expect(call.raw.slice(0, on[index].raw.length)).toEqual(on[index].raw));
		const talk = (raw: string[]) => raw.filter((message) => JSON.parse(message).role !== "system");
		calls.slice(1).forEach((call, index) => expect(talk(call.raw).slice(0, talk(calls[index].raw).length)).toEqual(talk(calls[index].raw)));
		const updates = turns.map(({ calls: [call] }) => call.raw.filter((raw) => JSON.parse(raw).role === "system").slice(1));
		expect(updates.map((each) => each.length)).toEqual([0, 1, 0]);
		expect(updates[1][0]).toContain("expert: databases");
		for (const call of turns[2].calls) expect(call.raw.join()).not.toMatch(/databases|dev3 user profile/);
		expect(turns.map(({ calls: [call] }) => call.meters[call.meters.length - 1].split(" · ").pop())).toEqual([PROFILE_RATE_REMINDER, PROFILE_RATE_REMINDER, PROFILE_GONE_REMINDER]);
	});

	it("sends no word of a profile turned off: not during that run, on its retry, after a restart, a compaction or a model switch, nor from an older build's addendum", () => {
		type Sent = { step: string; secret: boolean; versions: number; users: string[]; summary: boolean };
		const { sent, stored, outcomes } = output<{ off: { sent: Sent[]; stored: boolean[]; outcomes: string[] } }>("profile-check").off;
		expect(new Set(outcomes)).toEqual(new Set(["settled"]));
		const of = (step: string) => sent.filter((each) => each.step === step);
		expect(of("on").every(({ secret }) => secret)).toBe(true);
		// The run it was turned off in: the call that did it carried the profile, the failed one after it and its retry do not.
		expect(of("during").map(({ secret }) => secret)).toEqual([true, false, false]);
		for (const step of ["next", "restarted", "switched", "back", "compact", "compacted", "legacy-next", "legacy-compact", "legacy-compacted"]) {
			expect(of(step).length, step).toBeGreaterThan(0);
			expect(of(step).some(({ secret }) => secret), step).toBe(false);
		}
		expect(of("compact").some(({ summary }) => summary)).toBe(true);
		// The user's own words stay, those naming the same subject too.
		expect(of("back").pop()?.users).toEqual(["on", "during: my OWN-WORDS stay", "next", "restarted", "switched", "back"]);
		expect(of("legacy-next").pop()?.users).toEqual(["legacy", "legacy-next"]);
		expect(stored).toEqual([true, true]);
	});

	it("tells the time of every call, the date once a day, the turn's length and when a coordinator's user was last there", () => {
		const out = output<{ turns: Record<"coordinator" | "ordinary", { fresh: string[]; raw: string[][] }[]>; days: [string, string]; stamps: number; shown: string }>("meter-clock");
		const said = (chat: "coordinator" | "ordinary") => out.turns[chat].flatMap((turn) => turn.fresh.map((line) => / · (time .*) · reply style Balanced: /.exec(line)?.[1]));
		expect(said("coordinator")).toEqual([
			`time ${out.days[0]} 23:59:20 · turn 0s · user last active now`,
			// Midnight passed inside the turn: the new day's date, once.
			`time ${out.days[1]} 00:01:34 · turn 2m14s · user last active 37m ago`,
			"time 00:03:21 · turn 1s · user last active unknown",
			// The host never answered: the call goes on without it.
			"time 00:03:25 · turn 5s · user last active unknown",
			// A new worker: the date was told, and the turn is a new one.
			"time 00:16:41 · turn 1s · user last active 2h ago",
			"time 01:21:43 · turn 1h05m · user last active 2d ago",
		]);
		// Nobody but a coordinator hears of the user.
		expect(said("ordinary")).toEqual([`time ${out.days[1]} 01:23:20 · turn 0s`, "time 01:23:20 · turn 0s", "time 01:25:00 · turn 0s", "time 01:25:00 · turn 0s"]);
		// Each call is the whole one before it plus more, over midnight and a new worker: no line was told a new time.
		for (const turns of Object.values(out.turns)) {
			const calls = turns.flatMap((turn) => turn.raw);
			calls.slice(1).forEach((raw, index) => expect(raw.slice(0, calls[index].length)).toEqual(calls[index]));
		}
		expect(out.stamps).toBe(6);
		expect(out.shown).not.toContain("user last active");
	});

	describe("working updates", () => {
		type Turn = { outcome: string; left: number; raw: string[][]; lines: string[] };
		type Job = { outcome: string; left: number; requests: number; later: number; parked: number; reminded: number[]; did: string[]; results: string[]; answer: string };
		const out = () => output<{ turns: Record<string, Turn[]>; jobs: Record<string, Job>; compacted: { outcome: string; asked: string }; stampsWithReminder: number; shown: string }>("working-updates");
		/** Per call of a turn: how long and how many batches its own line says the user saw nothing; null without a reminder. */
		const reminded = (chat: string, turn = 0) => out().turns[chat][turn].lines.map((line) => /the user has seen no update for (\S+ and \d+) tool batch/.exec(line)?.[1] ?? null);
		const RULES = JSON.stringify(HARNESS_PROGRESS_RULES).slice(1, -1);

		it("reminds the agent on the call right after a long silent command, and is quiet again once it said something", () => {
			// The command itself blocks the agent: nothing is promised while it runs.
			expect(reminded("long-command")).toEqual([null, "10m00s and 1", null]);
			expect(reminded("short")).toEqual([null, null, null]);
		});

		it("counts a parallel batch once, and starts over only with something the user can see", () => {
			expect(reminded("parallel")).toEqual([null, null, null, null, null, null, "0s and 6", null]);
			expect(reminded("card")).toEqual([...Array(11).fill(null), "0s and 6"]);
			expect(reminded("hidden-text")).toEqual([null, null, null, null, null, null, "0s and 6"]);
		});

		it("backs off when it is ignored, and stops after three", () => {
			expect(reminded("ignored")).toEqual([null, "10m00s and 1", null, "12m40s and 3", null, "17m50s and 5", null, null]);
		});

		it("tells a retried call again, and never the first call of a new message, worker, compacted chat or restarted turn", () => {
			expect(reminded("retry")).toEqual([null, "1m20s and 1", "1m20s and 1", null]);
			expect([1, 2, 3].map((turn) => reminded("ignored", turn))).toEqual([[null, null], [null, "1m20s and 1"], [null, "1m20s and 1"]]);
			expect(reminded("planned", 1)).toEqual([null, "0s and 7"]);
		});

		it("does not count the time the user is asked, and reminds no discussion, subagent or chat without it", () => {
			for (const chat of ["approval", "question", "off", "discussion", "child"]) expect([chat, ...new Set(reminded(chat))]).toEqual([chat, null]);
		});

		it("asks the provider for nothing more than the agent's own calls", () => {
			for (const [chat, turns] of Object.entries(out().turns)) for (const turn of turns) expect([chat, turn.outcome, turn.left]).toEqual([chat, "settled", 0]);
			expect(Object.fromEntries(["short", "long-command", "ignored", "parallel", "retry"].map((chat) => [chat, out().turns[chat][0].raw.length]))).toEqual({ short: 3, "long-command": 3, ignored: 8, parallel: 8, retry: 4 });
		});

		it("changes nothing of the work: an update beside a call, or none at all, runs the same steps in as many requests as without the protocol", () => {
			const { baseline, heeded, ignored } = out().jobs;
			expect(baseline).toEqual({ outcome: "settled", left: 0, requests: 5, later: 0, parked: 0, reminded: [], did: ["edit", "build", "fix", "verify"], results: baseline.results, answer: "All done." });
			expect(baseline.results).toHaveLength(4);
			expect(heeded).toEqual({ ...baseline, reminded: [3, 5] });
			expect(ignored).toEqual({ ...baseline, reminded: [3] });
		});

		it("starts nothing again after a stop, a wait for approval or a reply without a call", () => {
			const { stopped, waiting, "report-only": reportOnly } = out().jobs;
			expect(stopped).toMatchObject({ outcome: "aborted", left: 2, requests: 2, later: 0, reminded: [2], did: ["build", "fix"], answer: "" });
			expect(waiting).toMatchObject({ outcome: "settled", parked: 1, left: 1, requests: 2, later: 0, reminded: [2], did: ["build"], answer: "" });
			// The limit of the protocol: a model that reports without a call ends its own turn, and dev3 does not go on for it.
			expect(reportOnly).toMatchObject({ outcome: "settled", left: 2, requests: 2, later: 0, reminded: [2], did: ["build"], answer: "" });
		});

		it("sends every past line again byte for byte, over messages and a new worker", () => {
			for (const [chat, turns] of Object.entries(out().turns)) {
				// The compaction, the restart (its file was cut back) and the promotion change the start of the request themselves.
				const runs = chat === "ignored" ? [turns.slice(0, 3), turns.slice(3)] : turns.map((turn) => [turn]);
				for (const run of runs) {
					const calls = run.flatMap((turn) => turn.raw);
					calls.slice(1).forEach((raw, index) => {
						// A failed call's own line leaves with it; everything before stays.
						const before = chat === "retry" ? calls[index].slice(0, -1) : calls[index];
						expect(raw.slice(0, before.length)).toEqual(before);
					});
				}
			}
			expect(out().stampsWithReminder).toBe(5);
		});

		it("puts the rules in the prompt once, for ordinary chats only, and shows the user none of it", () => {
			const systems = (chat: string, turn = 0) => out().turns[chat][turn].raw.map((raw) => raw.join("\n").split(RULES).length - 1);
			for (const chat of ["short", "ignored", "discussion", "planned", "promoted"]) expect([chat, ...new Set(systems(chat))]).toEqual([chat, 1]);
			expect(systems("planned", 1)).toEqual([1, 1]);
			for (const chat of ["off", "child"]) expect([chat, ...new Set(systems(chat))]).toEqual([chat, 0]);
			expect(systems("promoted", 1)).toEqual([0, 0]);
			expect(out().compacted.outcome).toBe("settled");
			expect(out().compacted.asked).not.toContain("the user has seen no update");
			expect(out().shown).not.toMatch(/the user has seen no update|Working updates/);
		});
	});

	it("steers the response style back after pi's own compaction inside a run, before the next reply and with no extra call", () => {
		const { midRun } = output<{ midRun: { outcome: string; lastText: string; replies: number; lastCall: string[]; order: string[] } }>("response-style");
		expect(midRun.outcome).toBe("settled");
		expect(midRun.lastText).toMatch(/^done after/);
		// The read, then the reply after its result: the steer rides on that reply, it asks for none of its own.
		expect(midRun.replies).toBe(2);
		expect(midRun.order.slice(-4)).toEqual(["toolResult", "compaction", "dev3.response-style", "assistant"]);
		expect(midRun.lastCall.filter((text) => text.includes("[dev3] Response style: Minimal"))).toHaveLength(1);
		expect(midRun.lastCall.join("\n")).not.toContain("three or more comparable values");
	});

	it("shows no cost on a new line, and keeps an old chat's on an API key, none on a subscription sign-in (review 2662 N-d)", () => {
		const out = output<Record<"subscription" | "apiKey", { outcome: string; meters: string[]; old: string[] }>>("meter-subscription");
		const lines = ["[dev3 meter] message 1 · call 1 · context unknown of 128k tokens", "[dev3 meter] message 1 · call 2 · context 15 of 128k tokens (0%)"];
		expect(out.subscription).toMatchObject({ outcome: "settled", meters: lines });
		expect(out.apiKey.meters).toEqual(lines);
		expect(out.subscription.old.slice(0, 2)).toEqual(lines);
		expect(out.apiKey.old.slice(0, 2)).toEqual([lines[0], `${lines[1]} · cost so far $0.015`]);
		expect(out.apiKey.old.slice(2).some((line) => line.includes("cost"))).toBe(false);
	});
});
