import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dayOf } from "../../bun/failure-counts";
import { failureStats } from "../commands/failure-stats";
import { recordExit } from "../failure-exit";

let home: string;
let said: string[];
const AGENT = { DEV3_TASK_ID: "task-of-acme", CLAUDE_CODE_SESSION_ID: "session-1" };
const run = (argv: string[], code: number, env: NodeJS.ProcessEnv = AGENT) => recordExit(argv, code, env, (text) => said.push(text));
const written = () => {
	const dir = join(home, "failure-counts");
	return readdirSync(dir).map((file) => file + readFileSync(join(dir, file), "utf8")).join("");
};

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "dev3-failures-"));
	said = [];
	vi.stubEnv("DEV3_HOME", home);
	vi.stubEnv("TMPDIR", home);
});
afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

it("keeps everything that was typed out of the counters", () => {
	run(["--instance", "acme", "pr", "create", "--title", "Acme secret plan"], 3);
	run(["message", "acme secret text", "--to", "/Users/jane/acme"], 1);
	run(["note", "acme-secret-sub"], 3);
	run(["acme-secret-command", "--acme"], 3);
	expect(written()).not.toMatch(/acme|secret|jane|session-1|Users/i);
	expect(failureStats().failures.map(({ kind, today }) => [kind, today]).sort()).toEqual([["message:1", 1], ["note:3", 1], ["pr-create:3", 1], ["unknown:3", 1]]);
});

it("counts neither a success nor the user's own no", () => {
	for (const code of [0, 6, 10, 22, 27, 36]) run(["task", "move"], code);
	expect(failureStats().failures).toEqual([]);
	expect(said).toEqual([]);
});

it("asks for a vent once per kind and chat, and not where it is known, off or a wrong flag", () => {
	run(["pr", "create"], 1);
	run(["pr", "create"], 1);
	expect(said).toEqual([expect.stringMatching(/^\[dev3\] .*--kind pr-create:1\n$/)]);
	run(["pr", "create"], 1, { ...AGENT, CLAUDE_CODE_SESSION_ID: "session-2" });
	expect(said).toHaveLength(2);
	run(["note", "add"], 3);
	run(["note", "add"], 1, {});
	run(["note", "add"], 1, { ...AGENT, DEV3_VENT_REMINDER: "off" });
	mkdirSync(join(home, "vents"));
	const vent = (name: string, text: string) => writeFileSync(join(home, "vents", `${dayOf(new Date())}_10-00_${name}.md`), text);
	vent("a", "# Dies\n\n_2026-12-26 10:00 · dev3 1.0.0 · terminal · kind note-add:1_\n\nx\n");
	vent("b", "# `dev3 message` loses the text\n\n_2026-12-26 10:00_\n\nx\n");
	run(["note", "add"], 1);
	run(["message", "hi"], 1);
	expect(said).toHaveLength(2);
	expect(failureStats()).toMatchObject({ vents: { today: 2 }, failures: expect.arrayContaining([expect.objectContaining({ kind: "note-add:1", today: 3, vents: { today: 1, yesterday: 0, lastWeek: 0 } })]) });
});
