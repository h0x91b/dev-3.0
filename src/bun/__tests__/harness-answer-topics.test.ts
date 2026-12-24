import { describe, expect, it } from "vitest";
import { ANSWER_TOPICS_RULE, namedTopics, TopicLineFilter, withoutTopicLine } from "../../shared/harness-answer-topics";
import { applyProfileEdit, emptyUserProfile, holdsProfileRecords, knownAnswerTopics, parseUserProfile, PROFILE_SECTION_LIMIT, profilePromptSection, type UserProfile } from "../../shared/user-profile";

const LINE = "<!-- dev3-topics: Backend, SQL -->";
const ANSWER = "Retry with the same key.\n\n- one\n- two";

const add = (profile: UserProfile, name: string, level: "newcomer" | "working" | "expert", id: string) => applyProfileEdit(profile, { type: "addTopic", name, level }, 1, id);
const profile = add(add(add(add(emptyUserProfile(), "Backend", "working", "be"), "SQL", "expert", "sql"), "Git", "newcomer", "git"), "CSS", "working", "css");

/** What a person sees of `text` streamed in pieces of `size`, and every state on the way. */
function stream(text: string, size: number): { shown: string; states: string[] } {
	const filter = new TopicLineFilter();
	const states: string[] = [];
	let shown = "";
	for (let at = 0; at < text.length; at += size) {
		shown += filter.add(text.slice(at, at + size));
		states.push(shown);
	}
	return { shown: shown + filter.end(), states };
}

describe("the hidden topic line", () => {
	it("leaves a finished text and gives its names", () => {
		expect(withoutTopicLine(`${ANSWER}\n\n${LINE}`)).toBe(ANSWER);
		expect(namedTopics(`${ANSWER}\n\n${LINE}`)).toEqual(["Backend", "SQL"]);
		expect(withoutTopicLine(LINE)).toBe("");
		expect(withoutTopicLine(`${LINE}\n\n${ANSWER}`).trim()).toBe(ANSWER);
		expect(withoutTopicLine(`${ANSWER} <!--dev3-topic:Backend-->  \n`)).toBe(ANSWER);
	});

	it.each(["<", "<!-", "<!--", "<!-- dev3", "<!-- dev3-topics", "<!-- dev3-topics: Back", "<!-- dev3-topics: Backend --"])("leaves nothing of a line cut off at %s", (cut) => {
		expect(withoutTopicLine(`${ANSWER}\n\n${cut}`)).toBe(ANSWER);
		expect(namedTopics(`${ANSWER}\n\n${cut}`)).toEqual([]);
	});

	it("goes even when the reply never closed its code fence", () => {
		expect(withoutTopicLine(`\`\`\`ts\nconst a = 1;\n\n${LINE}`)).toBe("```ts\nconst a = 1;");
	});

	it("touches no text that only looks like it, nor one that quotes it as code", () => {
		for (const text of ["a < b", "x <", "<!-- a note -->\nText", `Write \`${LINE}\` at the end.`, `\`\`\`html\n${LINE}\n\`\`\`\nThat is it.`, "trailing space  \n"]) expect(withoutTopicLine(text)).toBe(text);
		expect(namedTopics(`\`\`\`html\n${LINE}\n\`\`\`\nThat is it.`)).toEqual([]);
	});

	it.each([1, 2, 3, 7, 50])("never shows while it streams, in pieces of %i", (size) => {
		const { shown, states } = stream(`${ANSWER}\n\n${LINE}`, size);
		expect(shown.trimEnd()).toBe(ANSWER);
		for (const state of states) expect(`${ANSWER}\n\n`.startsWith(state)).toBe(true);
	});

	it("holds back no other text for good", () => {
		for (const text of ["if a < b then\n<b>bold</b> <!-- note --> end <", `Quote \`${LINE}\` here.`, `\`\`\`html\n${LINE}\n\`\`\`\nThat is it.`]) for (const size of [1, 4]) expect(stream(text, size).shown).toBe(text);
	});
});

describe("the topics of an answer", () => {
	it("are the profile's own: known names, each once, at most three, the main one first", () => {
		expect(knownAnswerTopics(["sql", "Cooking", "SQL", "back end", "Git", "CSS"], profile.topics)).toEqual([{ id: "sql", level: "expert" }, { id: "be", level: "working" }, { id: "git", level: "newcomer" }]);
		expect(knownAnswerTopics(["Cooking"], profile.topics)).toEqual([]);
	});

	it("are asked for in a dev3 Agent chat only, with the rest of the block as it was and within its cap", () => {
		const terminal = profilePromptSection(profile, { foreignCode: false });
		expect(terminal).not.toContain("dev3-topics");
		expect(profilePromptSection(profile, { foreignCode: false, namesTopics: true })).toBe(`${terminal}\n${ANSWER_TOPICS_RULE}`);
		const off = applyProfileEdit(profile, { type: "answerLabels", shown: false }, 0, "");
		expect(profilePromptSection(off, { foreignCode: false, namesTopics: true })).toBe(terminal);
		const empty = profilePromptSection(emptyUserProfile(), { foreignCode: false, namesTopics: true });
		expect(empty).not.toContain("dev3-topics");
		expect(holdsProfileRecords(empty)).toBe(false);
		let full = applyProfileEdit(profile, { type: "preferences", preferences: { length: "detailed", tables: true, note: "n".repeat(500) } }, 0, "");
		for (let i = 0; i < 90; i++) full = add(full, `a rather long topic${i}`, "working", `t${i}`);
		expect(profilePromptSection(full, { foreignCode: false, namesTopics: true }).length).toBeLessThanOrEqual(PROFILE_SECTION_LIMIT);
	});
});

describe("Undo of a level changed under an answer", () => {
	const stored = parseUserProfile({ version: 1, topics: [{ id: "a", name: "Backend", aliases: ["API"], level: "working", setBy: "agent", levelAt: 5, reason: "asked what a queue is", taskSeq: 12, unseen: true, suggestion: { level: "expert", reason: "x", at: 6 } }] });
	const before = stored.topics[0];
	const changed = applyProfileEdit(stored, { type: "setLevel", id: "a", level: "expert" }, 9, "");
	const undo = (from: UserProfile) => applyProfileEdit(from, { type: "restoreTopic", topic: before, current: changed.topics[0] }, 10, "");

	it("brings the whole earlier record back, who set it included", () => {
		expect(changed.topics[0]).not.toHaveProperty("reason");
		expect(undo(changed)).toEqual(stored);
	});

	it("is refused once the topic changed again, or is gone", () => {
		expect(() => undo(applyProfileEdit(changed, { type: "setLevel", id: "a", level: "newcomer" }, 11, ""))).toThrow("user-profile:changed");
		expect(() => undo(applyProfileEdit(changed, { type: "rename", id: "a", name: "Servers" }, 11, ""))).toThrow("user-profile:changed");
		expect(() => undo(applyProfileEdit(changed, { type: "deleteTopic", id: "a" }, 11, ""))).toThrow("user-profile:gone");
		expect(() => applyProfileEdit(changed, { type: "restoreTopic", topic: { ...before, id: "b" }, current: changed.topics[0] }, 10, "")).toThrow("user-profile:changed");
	});

	it("keeps the switch for the labels through the file and an erase, and shows them by default", () => {
		const off = applyProfileEdit(stored, { type: "answerLabels", shown: false }, 0, "");
		expect(parseUserProfile(JSON.parse(JSON.stringify(off)))).toEqual(off);
		expect(applyProfileEdit(off, { type: "erase" }, 0, "").answerLabels).toBe(false);
		expect(applyProfileEdit(off, { type: "answerLabels", shown: true }, 0, "")).toEqual(stored);
	});
});
