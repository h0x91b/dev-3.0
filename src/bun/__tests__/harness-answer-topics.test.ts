import { describe, expect, it } from "vitest";
import { ANSWER_TOPICS_RULE, answerMatter, namedTopics, TopicLineFilter, withoutTopicLine } from "../../shared/harness-answer-topics";
import { applyProfileEdit, emptyUserProfile, holdsProfileRecords, PROFILE_SECTION_LIMIT, profilePromptSection, type UserProfile } from "../../shared/user-profile";

const LINE = "<!-- dev3-topics: Backend, SQL -->";
const ANSWER = "Retry with the same key.\n\n- one\n- two";

const add = (profile: UserProfile, name: string, level: "newcomer" | "working" | "expert", id: string) => applyProfileEdit(profile, { type: "addTopic", name, level }, 1, id);
const profile = add(add(add(add(emptyUserProfile(), "Backend", "working", "be"), "SQL", "expert", "sql"), "Git", "newcomer", "git"), "CSS", "working", "css");

describe("the hidden topic line", () => {
	it("leaves a finished text and gives its names", () => {
		expect(withoutTopicLine(`${ANSWER}\n\n${LINE}`)).toBe(ANSWER);
		expect(namedTopics(`${ANSWER}\n\n${LINE}`)).toEqual(["Backend", "SQL"]);
		expect(withoutTopicLine(LINE)).toBe("");
		expect(withoutTopicLine(`${LINE}\n\n${ANSWER}`).trim()).toBe(ANSWER);
		expect(withoutTopicLine(`${ANSWER} <!--dev3-topic:Backend-->  \n`)).toBe(ANSWER);
	});

	it("touches no text that only looks like it, nor one that quotes it as code", () => {
		for (const text of ["a < b", "x <", "<!-- a note -->\nText", `Write \`${LINE}\` at the end.`, `\`\`\`html\n${LINE}\n\`\`\`\nThat is it.`, "trailing space  \n"]) expect(withoutTopicLine(text)).toBe(text);
		expect(namedTopics(`\`\`\`html\n${LINE}\n\`\`\`\nThat is it.`)).toEqual([]);
	});
});

describe("a reply's matter line", () => {
	it("files the reply only when it ends it, outside code", () => {
		const note = "<!-- dev3-matter: note -->";
		expect(answerMatter(`${ANSWER}\n${note}\n${LINE}`)).toEqual({ kind: "note" });
		expect(answerMatter(`Progress.\n${note}\nThe build failed.`)).toBeUndefined();
		expect(answerMatter(`Write:\n\`\`\`\`\n\`\`\`html\n${note}\n\`\`\`\n\`\`\`\``)).toBeUndefined();
	});
});

describe("a reply as it streams", () => {
	it("never shows a hidden line whose end is still to come", () => {
		const filter = new TopicLineFilter();
		const deltas = ["Reply <!-- dev3-matter: note -->\n", "<!", "-- dev3-topics: Backend -->"];
		expect(deltas.map((delta) => filter.add(delta)).join("") + filter.end()).toBe("Reply \n");
	});
});

describe("the topics of an answer", () => {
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

