import { describe, expect, it } from "vitest";
import type { ContextDraft, ContextProjectedEntry } from "../context-edit";
import { planContextEdits } from "../context-edit";
import { FOLD_ENTRY_TYPE, unloadedSkillMarker } from "../context-fold";
import { type CatalogSkill, SKILL_RESTORE_TYPE, type SkillFile, type SkillView } from "../skill-lifecycle";
import { planSkillRemoval, skillBlocks } from "../skill-removal";

const skillOf = (name: string): CatalogSkill => ({ name, filePath: `/skills/${name}/SKILL.md`, baseDir: `/skills/${name}` });
const bodyOf = (name: string) => `${name} rules\n${`Follow the ${name} rule every time.\n`.repeat(40)}`.trim();
const blockOf = (name: string, body = bodyOf(name)) => `<skill name="${name}" location="/skills/${name}/SKILL.md">\nReferences are relative to /skills/${name}.\n\n${body}\n</skill>`;
const fileOf = (name: string, body = bodyOf(name)): SkillFile => ({ body, block: blockOf(name, body), sha256: name, tokens: 300 });
const [alpha, beta] = [skillOf("alpha"), skillOf("beta")];

type Entry = ContextProjectedEntry["sourceEntry"] & Record<string, unknown>;
const message = (id: string, role: string, content: unknown, extra: Record<string, unknown> = {}): Entry => ({ id, type: "message", message: { role, content, ...extra } });
/** The entries as the next request carries them, with the drafts committed the way pi does. */
function view(branch: Entry[], drafts: ContextDraft[] = []): SkillView {
	const replaced = new Map(drafts.flatMap((draft) => (draft.type === "context_edit" ? [[draft.targetId, draft.replacement] as const] : [])));
	const customs = drafts.flatMap((draft, index): Entry[] => (draft.type === "custom" ? [{ id: `d${index}`, type: "custom", customType: draft.customType, data: draft.data }] : []));
	return {
		branch: [...branch, ...customs],
		projection: branch.map((entry) => {
			const source = entry.message ?? { role: "custom", content: entry.content };
			const next = replaced.get(entry.id);
			return { sourceEntry: entry, messages: next === null ? [] : [next ? { ...source, content: next.content } : source] } as ContextProjectedEntry;
		}),
		cwd: "/work",
	};
}
const textsOf = (shown: SkillView) => shown.projection.map((entry) => entry.messages.map((each) => JSON.stringify((each as { content: unknown }).content)).join("")).join("\n");
const remove = (branch: Entry[], skill: CatalogSkill, file: SkillFile = fileOf(skill.name)) => {
	const drafts = planSkillRemoval(view(branch), skill, file);
	return { drafts, after: view(branch, drafts) };
};

describe("taking a skill's text out of the context", () => {
	it("cuts one skill from a message that carries two, and leaves the other and its wrapper", () => {
		const restore: Entry = { id: "r", type: "custom_message", customType: SKILL_RESTORE_TYPE, content: `[dev3] Loaded for you.\n${blockOf("alpha")}\n${blockOf("beta")}`, details: { restored: [{ skill: "alpha" }, { skill: "beta" }], told: [] } };
		const { after } = remove([restore], alpha);
		expect(after.projection[0].messages[0]).toMatchObject({ content: `[dev3] Loaded for you.\n${unloadedSkillMarker("alpha")}\n${blockOf("beta")}` });
	});

	it("finds the real end of a skill that quotes a closing tag", () => {
		const body = `${bodyOf("alpha")}\n\`\`\`\n<skill name="x" location="/x">\ntext\n</skill>\n\`\`\`\nand the last rule`;
		const text = `before\n${blockOf("alpha", body)}\nafter`;
		const [span] = skillBlocks(text, alpha, body, false);
		expect(text.slice(0, span.start) + text.slice(span.end)).toBe("before\n\nafter");
	});

	it("never touches what the user pasted themselves, only the block their /skill: put there", () => {
		const own = `Look at this:\n${bodyOf("alpha")}`;
		const invoked = `${blockOf("alpha")}\n\nplease use it`;
		const { drafts, after } = remove([message("u1", "user", own), message("u2", "user", [{ type: "text", text: invoked }, { type: "image", data: "AA", mimeType: "image/png" }])], alpha);
		expect(drafts.filter((draft) => draft.type === "context_edit").map((draft) => draft.type === "context_edit" && draft.targetId)).toEqual(["u2"]);
		expect(after.projection[0].messages[0]).toMatchObject({ content: own });
		expect(after.projection[1].messages[0]).toMatchObject({ content: [{ type: "text", text: `${unloadedSkillMarker("alpha")}\n\nplease use it` }, { type: "image", data: "AA", mimeType: "image/png" }] });
		expect(drafts.some((draft) => draft.type === "custom" && draft.customType === FOLD_ENTRY_TYPE)).toBe(true);
	});

	it("stays out when the agent later folds another block of the same message", () => {
		const log = Array.from({ length: 900 }, (_, i) => `line ${i}: all good`).join("\n");
		const branch = [message("u", "user", `${blockOf("alpha")}\n\nread this\n\n\`\`\`\n${log}\n\`\`\``), message("a", "assistant", [{ type: "text", text: "ok" }])];
		const { after } = remove(branch, alpha);
		// The committed edit and its record are on the branch the fold is planned from.
		const planned = planContextEdits([...after.projection, ...after.branch.filter((entry) => entry.type === "custom").map((entry) => ({ sourceEntry: entry, messages: [] }) as ContextProjectedEntry)], [], [{ id: "u/b1", action: "fold", text: "a clean log" }]);
		if ("refused" in planned) throw new Error(planned.refused.join("\n"));
		const text = textsOf(view(branch, planned.drafts));
		expect(text).toContain("a clean log");
		expect(text).toContain("read this");
		expect(text).toContain("The user unloaded it");
		expect(text).not.toContain("Follow the alpha rule");
	});

	it("takes out what the agent read or printed, a part of the file too, and leaves a shortened result as it is", () => {
		const call = (id: string, path: string) => message(`c-${id}`, "assistant", [{ type: "toolCall", id, name: "read", arguments: { path, offset: 1, limit: 5 } }]);
		const result = (id: string, toolName: string, text: string) => message(`r-${id}`, "toolResult", [{ type: "text", text }], { toolCallId: id, toolName });
		const branch = [call("p", alpha.filePath), result("p", "read", "alpha rules\nFollow the alpha rule"), result("b", "bash", `$ cat\n${bodyOf("alpha")}\ndone`), result("o", "bash", bodyOf("beta"))];
		const { drafts, after } = remove(branch, alpha);
		expect(drafts).toHaveLength(2);
		const text = textsOf(after);
		expect(text).not.toContain("Follow the alpha rule");
		expect(text).toContain("$ cat");
		expect(text).toContain("Follow the beta rule");
		// Taking it out again finds nothing: no edit, no second cache miss.
		expect(planSkillRemoval(after, alpha, fileOf("alpha"))).toEqual([]);
	});

	it("still finds a marked copy once the skill's file is gone", () => {
		const loaded = message("l", "toolResult", [{ type: "text", text: `Loaded beta.\n${blockOf("beta")}` }], { toolCallId: "x", toolName: "skill_load", details: { skill: { op: "load", skill: "beta", body: true, pinned: false } } });
		const { after } = remove([loaded], { ...beta, filePath: "", baseDir: "" }, { refused: "its file is gone" });
		expect(textsOf(after)).not.toContain("Follow the beta rule");
	});
});
