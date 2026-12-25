import { describe, expect, it } from "vitest";
import type { ContextDraft, ContextProjectedEntry } from "../context-edit";
import { FOLD_ENTRY_TYPE, unloadedSkillMarker } from "../context-fold";
import { type CatalogSkill, type SkillFile, type SkillView } from "../skill-lifecycle";
import { planSkillRemoval } from "../skill-removal";

const skillOf = (name: string): CatalogSkill => ({ name, filePath: `/skills/${name}/SKILL.md`, baseDir: `/skills/${name}` });
const bodyOf = (name: string) => `${name} rules\n${`Follow the ${name} rule every time.\n`.repeat(40)}`.trim();
const blockOf = (name: string, body = bodyOf(name)) => `<skill name="${name}" location="/skills/${name}/SKILL.md">\nReferences are relative to /skills/${name}.\n\n${body}\n</skill>`;
const fileOf = (name: string, body = bodyOf(name)): SkillFile => ({ body, block: blockOf(name, body), sha256: name, tokens: 300 });
const alpha = skillOf("alpha");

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
const remove = (branch: Entry[], skill: CatalogSkill, file: SkillFile = fileOf(skill.name)) => {
	const drafts = planSkillRemoval(view(branch), skill, file);
	return { drafts, after: view(branch, drafts) };
};

describe("taking a skill's text out of the context", () => {
	it("never touches what the user pasted themselves, only the block their /skill: put there", () => {
		const own = `Look at this:\n${bodyOf("alpha")}`;
		const invoked = `${blockOf("alpha")}\n\nplease use it`;
		const { drafts, after } = remove([message("u1", "user", own), message("u2", "user", [{ type: "text", text: invoked }, { type: "image", data: "AA", mimeType: "image/png" }])], alpha);
		expect(drafts.filter((draft) => draft.type === "context_edit").map((draft) => draft.type === "context_edit" && draft.targetId)).toEqual(["u2"]);
		expect(after.projection[0].messages[0]).toMatchObject({ content: own });
		expect(after.projection[1].messages[0]).toMatchObject({ content: [{ type: "text", text: `${unloadedSkillMarker("alpha")}\n\nplease use it` }, { type: "image", data: "AA", mimeType: "image/png" }] });
		expect(drafts.some((draft) => draft.type === "custom" && draft.customType === FOLD_ENTRY_TYPE)).toBe(true);
	});
});
