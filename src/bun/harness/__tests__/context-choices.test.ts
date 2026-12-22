import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changeContextChoices, type HarnessContextChange, type HarnessContextChoicesState, NO_CONTEXT_CHOICES, parseContextChoices, pendingContextChoices, pendingCount } from "../../../shared/harness-context-choices";
import { CONTEXT_CHOICES_FILE, forgetSessionChoices, markChoicesApplied, readContextChoices, saveContextChange } from "../context-choices";

const EMPTY: HarnessContextChoicesState = { chosen: NO_CONTEXT_CHOICES, applied: NO_CONTEXT_CHOICES };
const run = (state: HarnessContextChoicesState, ...changes: HarnessContextChange[]) => changes.reduce((now, change, index) => changeContextChoices(now, change, `c${index}`), state);
const sent = (state: HarnessContextChoicesState): HarnessContextChoicesState => ({ chosen: state.chosen, applied: state.chosen });

describe("what the user changed in a chat's context", () => {
	it("waits for the next message, and flipping it back leaves nothing waiting", () => {
		const hidden = run(EMPTY, { kind: "skill-listed", skill: "tdd", listed: false }, { kind: "server", server: "docs", on: false }, { kind: "tool", server: "git", tool: "mcp__git__push", loaded: false }, { kind: "skill-text", skill: "tdd", text: "unloaded" });
		expect(pendingContextChoices(hidden)).toEqual({
			skillsListed: [{ skill: "tdd", listed: false }],
			skills: [{ skill: "tdd", text: "unloaded", pinned: false }],
			servers: [{ server: "docs", on: false }],
			tools: [{ tool: "mcp__git__push", server: "git", loaded: false }],
		});
		const back = run(hidden, { kind: "skill-listed", skill: "tdd", listed: true }, { kind: "server", server: "docs", on: true }, { kind: "tool", server: "git", tool: "mcp__git__push", loaded: true }, { kind: "skill-text", skill: "tdd", text: null });
		expect(pendingCount(pendingContextChoices(back))).toBe(0);
	});

	it("undoes only what waits", () => {
		const first = sent(run(EMPTY, { kind: "skill-listed", skill: "tdd", listed: false }));
		const undone = run(first, { kind: "server", server: "docs", on: false }, { kind: "undo" });
		expect(undone.chosen).toMatchObject({ hiddenSkills: ["tdd"], serversOff: [] });
	});

	it("inherits the shared settings again and keeps the loaded texts", () => {
		const state = sent(run(EMPTY, { kind: "skill-listed", skill: "tdd", listed: false }, { kind: "server", server: "docs", on: false }, { kind: "tool", server: "git", tool: "mcp__git__push", loaded: false }, { kind: "skill-text", skill: "tdd", text: "loaded" }));
		const inherited = run(state, { kind: "inherit" });
		expect(inherited.chosen).toMatchObject({ hiddenSkills: [], serversOff: [], skills: { tdd: { text: "loaded" } }, tools: { mcp__git__push: { loaded: false } } });
		expect(pendingContextChoices(inherited)).toMatchObject({ skills: [], tools: [] });
	});

	it("pins a text that is about to load with the same click record", () => {
		const state = run(EMPTY, { kind: "skill-text", skill: "tdd", text: "loaded" }, { kind: "skill-pin", skill: "tdd", pinned: true });
		expect(pendingContextChoices(state).skills).toEqual([{ skill: "tdd", text: "loaded", pinned: true }]);
	});

	it("refuses a change that names nothing or no known kind, and drops damaged entries", () => {
		expect(() => changeContextChoices(EMPTY, { kind: "server", server: "", on: false }, "x")).toThrow();
		expect(() => changeContextChoices(EMPTY, { kind: "nope", skill: "a" } as never, "x")).toThrow();
		expect(parseContextChoices({ hiddenSkills: ["a", 1, "a"], serversOff: "x", skills: { a: { id: "1" }, b: { id: "2", text: "loaded" } }, tools: { t: { id: "3", loaded: "yes", server: "s" } } })).toEqual({ hiddenSkills: ["a"], serversOff: [], skills: { b: { id: "2", text: "loaded" } }, tools: {} });
	});
});

describe("context-choices.json", () => {
	let dir = "";
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dev3-choices-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	it("reads as nothing chosen when missing or damaged", () => {
		expect(readContextChoices(dir)).toEqual(EMPTY);
		writeFileSync(join(dir, CONTEXT_CHOICES_FILE), "{ torn");
		expect(readContextChoices(dir)).toEqual(EMPTY);
	});

	it("keeps a click made after the message went out waiting", async () => {
		const { chosen } = await saveContextChange(dir, { kind: "skill-text", skill: "a", text: "loaded" });
		await saveContextChange(dir, { kind: "skill-text", skill: "b", text: "loaded" });
		expect(pendingContextChoices(await markChoicesApplied(dir, chosen)).skills.map((each) => each.skill)).toEqual(["b"]);
	});

	it("forgets a conversation's texts on a restart, and keeps what is off", async () => {
		await saveContextChange(dir, { kind: "skill-text", skill: "a", text: "loaded" });
		await saveContextChange(dir, { kind: "skill-listed", skill: "b", listed: false });
		await saveContextChange(dir, { kind: "tool", server: "s", tool: "mcp__s__t", loaded: false });
		const state = await forgetSessionChoices(dir);
		expect(state.chosen).toMatchObject({ hiddenSkills: ["b"], skills: {}, tools: { mcp__s__t: { loaded: false } } });
		expect(pendingCount(pendingContextChoices(state))).toBe(0);
	});
});
