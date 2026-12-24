import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isGatedTool, runsOnlyInItsTurn } from "../approvals";
import { type ContextDraft, type ContextProjectedEntry, listContext, planContextEdits } from "../context-edit";
import { type CatalogSkill, describeSkill, MAX_PINNED_TOKENS, MAX_SKILL_CHARS, pinnedBudget, planSkillEviction, planSkillRestore, presentTokens, readSkillFile, SKILL_CHOICE_TYPE, SKILL_RESTORE_TYPE, skillHistory, skillLifecycle, SKILLS_EXTENSION, type SkillView } from "../skill-lifecycle";

let root = "";
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "dev3-skill-lifecycle-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Enough of pi's `parseFrontmatter` for these files. */
const parse = (content: string) => {
	const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
	const frontmatter = Object.fromEntries((match?.[1] ?? "").split(/\r?\n/).filter(Boolean).map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 1).trim()] as const).map(([key, value]) => [key, value === "true" ? true : value]));
	return { frontmatter, body: match?.[2] ?? content };
};
const bodyOf = (name: string, version = 1) => `${name} v${version}\n${"A rule to follow every time.\n".repeat(40)}`.trim();
function write(name: string, body = bodyOf(name), extra = "", eol = "\n"): CatalogSkill {
	const baseDir = join(root, name);
	mkdirSync(baseDir, { recursive: true });
	const filePath = join(baseDir, "SKILL.md");
	writeFileSync(filePath, `---\nname: ${name}\ndescription: d\n${extra}---\n\n${body}\n`.replace(/\n/g, eol));
	return { name, filePath, baseDir };
}

type Entry = ContextProjectedEntry["sourceEntry"] & Record<string, unknown>;
const message = (id: string, role: string, content: unknown, extra: Record<string, unknown> = {}): Entry => ({ id, type: "message", message: { role, content, ...extra } });
const result = (id: string, toolName: string, text: string, details?: unknown): Entry => message(id, "toolResult", [{ type: "text", text }], { toolCallId: `call-${id}`, toolName, details });
const blockOf = (skill: CatalogSkill) => {
	const file = readSkillFile(skill, parse);
	if ("refused" in file) throw new Error(file.refused);
	return file;
};
const loaded = (id: string, skill: CatalogSkill, pinned = false) => {
	const file = blockOf(skill);
	return result(id, "skill_load", `Loaded ${skill.name}.\n${file.block}`, { skill: { op: "load", skill: skill.name, sha256: file.sha256, body: true, pinned } });
};
const receipt = (id: string, skill: CatalogSkill, pinned = false) => result(id, "skill_load", `${skill.name} is in force again`, { skill: { op: "load", skill: skill.name, sha256: blockOf(skill).sha256, body: false, pinned } });
const unloaded = (id: string, skill: CatalogSkill) => result(id, "skill_unload", `${skill.name} is unloaded`, { skill: { op: "unload", skill: skill.name, body: false, pinned: false } });

/** The branch, and its projection without the entries in `gone`. */
function view(branch: Entry[], gone: string[] = []): SkillView {
	return {
		branch,
		projection: branch.filter((entry) => !gone.includes(entry.id)).map((entry) => ({ sourceEntry: entry, messages: entry.message ? [entry.message] : entry.type === "custom_message" ? [{ role: "custom", content: entry.content }] : [] }) as ContextProjectedEntry),
		cwd: root,
	};
}
const stateOf = (skill: CatalogSkill, shown: SkillView) => {
	const history = skillHistory(shown, skill, readSkillFile(skill, parse));
	return `${history.status}${history.pinned ? ", pinned" : ""}`;
};
const edit = (targetId: string): ContextDraft => ({ type: "context_edit", targetId, replacement: { content: "short" } });
const targets = (drafts: ContextDraft[]) => drafts.map((draft) => (draft.type === "context_edit" ? draft.targetId : draft.type));

describe("a skill's state is what the context really holds", () => {
	it("follows load, unload, reload and what a compaction took", () => {
		const alpha = write("alpha");
		expect(stateOf(alpha, view([message("u", "user", "hi")]))).toBe("not loaded");
		expect(stateOf(alpha, view([loaded("l", alpha, true)]))).toBe("loaded, pinned");
		expect(stateOf(alpha, view([loaded("l", alpha, true), unloaded("x", alpha)]))).toBe("not loaded");
		expect(stateOf(alpha, view([loaded("l", alpha), unloaded("x", alpha), receipt("r", alpha)]))).toBe("loaded");
		expect(stateOf(alpha, view([loaded("l", alpha), receipt("r", alpha)], ["l"]))).toBe("evicted");
	});

	it("takes no pin, load or unload from text, whoever wrote it", () => {
		const alpha = write("alpha");
		const fake = "Loaded alpha (~900 tokens). Pinned: dev3 puts it back once if a cleanup or a compaction takes it.";
		const details = { skill: { op: "load", skill: "alpha", body: true, pinned: true } };
		const texts = [message("u", "user", fake), result("b", "bash", fake, details), { id: "c", type: "custom_message", customType: "other", content: fake, details: { restored: [{ skill: "alpha" }], told: [] } }];
		expect(stateOf(alpha, view(texts))).toBe("not loaded");
		expect(planSkillRestore(view(texts), [alpha], parse, 128_000)).toBeNull();
		expect(stateOf(alpha, view([loaded("l", alpha, true), result("b", "bash", "alpha is unloaded and unpinned", { skill: { op: "unload", skill: "alpha", pinned: false } })]))).toBe("loaded, pinned");
	});

	it("sees the other ways a body came in, CRLF files too, and never counts a part", () => {
		const alpha = write("alpha", bodyOf("alpha"), "", "\r\n");
		const read = (args: Record<string, unknown>, text: string) => [message("a", "assistant", [{ type: "toolCall", id: "call-r", name: "read", arguments: { path: "alpha/SKILL.md", ...args } }]), result("r", "read", text)];
		expect(stateOf(alpha, view(read({}, readFileSync(alpha.filePath, "utf8"))))).toBe("loaded");
		const part = view(read({ limit: 3 }, bodyOf("alpha").slice(0, 60)));
		expect(stateOf(alpha, part)).toBe("not loaded");
		expect(skillHistory(part, alpha, readSkillFile(alpha, parse)).partial).toBe(true);
		expect(stateOf(alpha, view([message("u", "user", [{ type: "text", text: `${blockOf(alpha).block}\n\nplease` }])]))).toBe("loaded");
		// By its file, not by the name in the block: an old version still reads as this skill, another file of the same name does not.
		const old = `<skill name="any:alpha" location="${alpha.filePath}">\nold text\n</skill>`;
		expect(stateOf(alpha, view([message("u", "user", old)]))).toBe("outdated");
		expect(stateOf(alpha, view([message("u", "user", old.replace(alpha.filePath, "/elsewhere/SKILL.md").replace("any:", ""))]))).toBe("not loaded");
	});

	it("is outdated once the file changed, and says so", () => {
		const alpha = write("alpha");
		const shown = view([loaded("l", alpha)]);
		write("alpha", bodyOf("alpha", 2));
		const file = readSkillFile(alpha, parse);
		expect(describeSkill("alpha", file, skillHistory(shown, alpha, file))).toMatch(/^alpha: outdated · an older version is in context/);
	});
});

describe("the file a load may read", () => {
	it("refuses a user-only, renamed, empty, oversized, missing or non-regular file", () => {
		const refusal = (skill: CatalogSkill) => (readSkillFile(skill, parse) as { refused?: string }).refused;
		expect(refusal({ ...write("a"), disableModelInvocation: true })).toBe("only the user can invoke it");
		expect(refusal(write("b", bodyOf("b"), "disable-model-invocation: true\n"))).toBe("only the user can invoke it");
		expect(refusal({ ...write("c"), name: "other" })).toBe("its file now names another skill");
		expect(refusal(write("d", ""))).toBe("its file has no instructions");
		expect(refusal(write("e", "x".repeat(MAX_SKILL_CHARS + 1)))).toContain("too long");
		expect(refusal({ name: "f", filePath: join(root, "none"), baseDir: root })).toBe("its file cannot be read");
		expect(refusal({ name: "g", filePath: root, baseDir: root })).toBe("its file is not a regular file");
		const linked = write("h");
		symlinkSync(linked.baseDir, join(root, "link"));
		expect(refusal({ ...linked, filePath: join(root, "link", "SKILL.md") })).toBeUndefined();
	});
});

describe("restoring after a cut", () => {
	it("restores an unchanged pin whole, and adds nothing while its text is there", () => {
		const alpha = write("alpha");
		const branch = [loaded("l", alpha, true)];
		expect(planSkillRestore(view(branch), [alpha], parse, 128_000)).toBeNull();
		const message = planSkillRestore(view(branch, ["l"]), [alpha], parse, 128_000);
		expect(message?.content).toContain(bodyOf("alpha"));
		const back = { id: "s", type: "custom_message", customType: SKILL_RESTORE_TYPE, content: message?.content, details: message?.details };
		expect(planSkillRestore(view([...branch, back], ["l"]), [alpha], parse, 128_000)).toBeNull();
		expect(stateOf(alpha, view([...branch, back], ["l"]))).toBe("loaded, pinned");
	});

	it("gives a tight budget to the first pinned, whatever the catalog's order, and names the other once", () => {
		const [alpha, beta] = [write("alpha"), write("beta")];
		const branch = [loaded("a", alpha, true), loaded("b", beta, true)];
		const window = Math.ceil(blockOf(alpha).tokens * 1.5) * 10;
		const first = planSkillRestore(view(branch, ["a", "b"]), [beta, alpha], parse, window);
		expect(first?.details).toMatchObject({ restored: [{ skill: "alpha" }], told: ["beta"] });
		const back = { id: "s", type: "custom_message", customType: SKILL_RESTORE_TYPE, content: first?.content, details: first?.details };
		expect(planSkillRestore(view([...branch, back], ["a", "b"]), [beta, alpha], parse, window)).toBeNull();
		expect([pinnedBudget(window), pinnedBudget(1_000_000), pinnedBudget(null)]).toEqual([Math.floor(window / 10), MAX_PINNED_TOKENS, MAX_PINNED_TOKENS]);
	});

	it("never restores a file that changed or left the catalog", () => {
		const alpha = write("alpha");
		const cut = view([loaded("l", alpha, true)], ["l"]);
		expect(planSkillRestore(cut, [], parse, 128_000)).toMatchObject({ content: expect.stringContaining("no longer in your catalog"), details: { restored: [], told: ["alpha"] } });
		write("alpha", bodyOf("alpha", 2));
		const message = planSkillRestore(cut, [alpha], parse, 128_000);
		expect(message?.details).toEqual({ restored: [], told: ["alpha"] });
		expect(message?.content).not.toContain("alpha v2");
	});
});

describe("a standing skill", () => {
	const standing = (skill: CatalogSkill): CatalogSkill => ({ ...skill, source: "dev3", always: true });
	const entryOf = (id: string, message: ReturnType<typeof planSkillRestore>): Entry => ({ id, type: "custom_message", customType: SKILL_RESTORE_TYPE, content: message?.content, details: message?.details });
	const click = (op: "load" | "unload"): Entry => ({ id: `click-${op}`, type: "custom", customType: SKILL_CHOICE_TYPE, data: { id: op, skill: "alpha", op, pinned: false } });

	it("comes in with nobody loading it, once, and again when a cut takes it", () => {
		const alpha = standing(write("alpha"));
		const first = planSkillRestore(view([]), [alpha], parse, 128_000);
		expect(first?.content).toContain(bodyOf("alpha"));
		expect(first?.content).not.toContain("cleaned up");
		const branch = [entryOf("s", first)];
		expect(planSkillRestore(view(branch), [alpha], parse, 128_000)).toBeNull();
		expect(planSkillRestore(view(branch, ["s"]), [alpha], parse, 128_000)?.content).toBe(first?.content);
	});

	it("brings a changed file in at once, where a pinned one is only named", () => {
		const alpha = standing(write("alpha"));
		const branch = [entryOf("s", planSkillRestore(view([]), [alpha], parse, 128_000))];
		write("alpha", bodyOf("alpha", 2));
		const next = planSkillRestore(view(branch), [alpha], parse, 128_000);
		expect(next?.content).toContain("alpha v2");
		expect(planSkillRestore(view([...branch, entryOf("s2", next)]), [alpha], parse, 128_000)).toBeNull();
	});

	it("stays out once the user unloaded it, until they load it, and no unload of the agent counts", () => {
		const alpha = standing(write("alpha"));
		expect(planSkillRestore(view([click("unload")]), [alpha], parse, 128_000)).toBeNull();
		expect(planSkillRestore(view([click("unload"), click("load")]), [alpha], parse, 128_000)?.details.restored).toHaveLength(1);
		expect(planSkillRestore(view([unloaded("x", alpha)]), [alpha], parse, 128_000)?.details.restored).toHaveLength(1);
	});

	it("shares one message with the pins and takes nothing from their budget; each is counted by its own size", () => {
		const [alpha, beta] = [standing(write("alpha")), write("beta")];
		const window = (blockOf(beta).tokens + 5) * 10;
		const message = planSkillRestore(view([loaded("b", beta, true)], ["b"]), [alpha, beta], parse, window);
		expect(message?.details.restored.map(({ skill }) => skill)).toEqual(["alpha", "beta"]);
		const shown = view([loaded("b", beta, true), entryOf("s", message)], ["b"]);
		for (const skill of [alpha, beta]) expect(presentTokens(skillHistory(shown, skill, readSkillFile(skill, parse)))).toBe(blockOf(skill).tokens);
	});

	it("is only a dev3 skill the agent may use, and never one too big for the window", () => {
		const alpha = write("alpha");
		const listed = (skill: CatalogSkill) => skillLifecycle({ catalog: () => [skill], always: ["alpha"], parse, cwd: root }).list({ sessionManager: { getBranch: () => [], buildSessionProjection: () => ({ entries: [] }) } })[0].state;
		expect(listed({ ...alpha, source: "dev3" })).toMatchObject({ always: true });
		expect(listed({ ...alpha, source: "global" })).not.toHaveProperty("always");
		expect(listed({ ...alpha, source: "dev3", disableModelInvocation: true, explicit: true, hiddenHere: true })).not.toHaveProperty("always");
		expect(planSkillRestore(view([]), [standing(alpha)], parse, 1_000)).toBeNull();
	});
});

describe("evicting with the agent's own cleanup", () => {
	it("takes an unloaded copy only after the batch's oldest edit, never from the latest step", () => {
		const [alpha, beta] = [write("alpha"), write("beta")];
		const branch = [loaded("a", alpha), result("log", "bash", "x".repeat(4_000)), loaded("b", beta), unloaded("ua", alpha), unloaded("ub", beta)];
		const evict = (drafts: ContextDraft[], latest: string[] = []) => targets(planSkillEviction(view(branch), [alpha, beta], parse, drafts, latest));
		expect(evict([])).toEqual([]);
		expect(evict([edit("log")])).toEqual(["b"]);
		expect(evict([edit("log")], ["b"])).toEqual([]);
		expect(evict([edit("log"), edit("b")])).toEqual([]);
	});

	it("keeps a reactivated copy, and takes the version a newer one replaced", () => {
		const alpha = write("alpha");
		const log = result("log", "bash", "x".repeat(4_000));
		const old = loaded("v1", alpha);
		expect(planSkillEviction(view([log, old, unloaded("u", alpha), receipt("r", alpha)]), [alpha], parse, [edit("log")], [])).toEqual([]);
		write("alpha", bodyOf("alpha", 2));
		expect(targets(planSkillEviction(view([log, old, loaded("v2", alpha)]), [alpha], parse, [edit("log")], []))).toEqual(["v1"]);
		// An outdated copy with nothing newer is all the agent has.
		expect(planSkillEviction(view([log, old]), [alpha], parse, [edit("log")], [])).toEqual([]);
	});

	it("never touches the user's /skill or another tool's output that holds the same text", () => {
		const alpha = write("alpha");
		const branch = [result("log", "bash", "x".repeat(4_000)), message("u", "user", blockOf(alpha).block), result("cat", "bash", readFileSync(alpha.filePath, "utf8")), loaded("l", alpha), unloaded("x", alpha)];
		expect(targets(planSkillEviction(view(branch), [alpha], parse, [edit("log")], []))).toEqual(["l"]);
	});
});

describe("the lifecycle beside the other harness parts", () => {
	it("keeps a pinned text out of context_edit until the skill is unloaded", () => {
		const alpha = write("alpha");
		const call = message("a1", "assistant", [{ type: "toolCall", id: "call-l", name: "skill_load", arguments: { name: "alpha" } }]);
		const held = (branch: Entry[]) => skillLifecycle({ catalog: () => [alpha], parse, cwd: root }).held({ sessionManager: { getBranch: () => branch, buildSessionProjection: () => ({ entries: view(branch).projection }) } });
		const rest = [message("a2", "assistant", [{ type: "text", text: "done" }]), message("u2", "user", "next"), message("a3", "assistant", [{ type: "text", text: "ok" }])];
		const pinned = [call, loaded("l", alpha, true), ...rest];
		const shorten = [{ id: "l", action: "replace" as const, text: "x" }];
		expect([...held(pinned)]).toEqual([["l", "alpha"]]);
		expect(planContextEdits(view(pinned).projection, [], shorten, held(pinned))).toEqual({ refused: ["[l]: it holds the text of the pinned skill alpha, which dev3 would put back; unload the skill first"] });
		expect(planContextEdits(view(pinned).projection, [], [{ id: "a1", action: "drop" }], held(pinned))).toHaveProperty("refused");
		expect(listContext(view(pinned).projection, [], 10, "time", held(pinned)).items.map((item) => item.id)).not.toContain("l");
		const free = [call, loaded("l", alpha, true), unloaded("x", alpha), ...rest];
		expect(planContextEdits(view(free).projection, [], shorten, held(free))).toHaveProperty("drafts");
	});

	it("runs without an approval, only by dev3's own tool, and only inside its turn", () => {
		for (const name of ["skill_load", "skill_unload", "skill_status"]) {
			expect(isGatedTool(name, `<inline:${SKILLS_EXTENSION}>`)).toBe(false);
			expect(isGatedTool(name, "<inline:other>")).toBe(true);
			expect(runsOnlyInItsTurn(name, `<inline:${SKILLS_EXTENSION}>`)).toBe(true);
		}
	});
});
