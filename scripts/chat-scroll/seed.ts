/**
 * Seeds a long synthetic dev3 Agent chat into this worktree's QA scope, for `measure.swift` and `measure.mjs`.
 * Its mix is measured on a real coordinator chat (row kinds, lengths, tool runs, blocks, media); its text is invented.
 *
 *   bun scripts/chat-scroll/seed.ts [turns=1500]     # after one start of the scoped dev server, then restart it
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { picturePng } from "../../src/bun/harness/__tests__/fixtures/png";
import { projectStorageKey } from "../../src/shared/project-storage-key";
import { qaScopeRoot } from "../qa-scope";

const TASK = "c0a75c01-0000-4000-8000-000000000001";
const turns = Number(process.argv[2] ?? 1500);
const root = qaScopeRoot(resolve(import.meta.dir, "../.."), "seeded");
const home = join(root, "home", ".dev3.0");
if (!existsSync(join(home, "projects.json"))) throw new Error("Start the dev server once with DEV3_QA_SCOPE=seeded first");
const [project] = JSON.parse(readFileSync(join(home, "projects.json"), "utf8"));

let state = 20261227;
const random = () => {
	state = (state * 1103515245 + 12345) & 0x7fffffff;
	return state / 0x7fffffff;
};
const chance = (p: number) => random() < p;
/** A value from measured quantiles (10, 25, 50, 75, 90 and 99%), linear between them. */
const quantile = (q: readonly number[]) => {
	const marks = [0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.99, 1];
	const values = [q[0] * 0.4, ...q, q[5] * 1.1];
	const at = random();
	const i = Math.max(1, marks.findIndex((mark) => mark >= at));
	return Math.round(values[i - 1] + ((values[i] - values[i - 1]) * (at - marks[i - 1])) / (marks[i] - marks[i - 1]));
};
const WORDS = "the scroll window holds a line while older rows arrive above it and each picture keeps its measured height so nothing on screen moves when the reader goes back through a long day of builds reviews merges releases and short notes about what changed why it matters and which check proves that it works".split(" ");
const words = (chars: number) => {
	let out = "";
	while (out.length < chars) out += (out ? " " : "") + WORDS[Math.floor(random() * WORDS.length)] + (chance(0.08) ? "." : chance(0.05) ? "," : "");
	return out ? `${out[0].toUpperCase()}${out.slice(1)}.` : "";
};

const worktree = join(root, "chat-scroll-worktree");
mkdirSync(join(worktree, "shots"), { recursive: true });
const SIZES: [number, number][] = [[1440, 900], [390, 844], [800, 600], [1200, 400], [640, 1200], [1000, 1000]];
SIZES.forEach(([w, h], i) => writeFileSync(join(worktree, "shots", `shot-${i}.png`), picturePng(w, h, i % 2 ? "edit" : "new")));

const media = () => {
	const i = Math.floor(random() * SIZES.length);
	return `<media src="shots/shot-${i}.png" alt="Synthetic picture ${SIZES[i].join(" by ")}" />`;
};
const card = () => {
	const kind = random();
	if (kind < 0.35) return `<div class="card"><div class="spread"><span class="title">${words(24)}</span><span class="status"><span class="dot"></span>Ready</span></div><dl class="kv"><dt>Tests</dt><dd>${Math.floor(random() * 5000)} passed</dd><dt>Note</dt><dd>${words(60)}</dd></dl></div>`;
	if (kind < 0.55) return `<ol class="steps">${Array.from({ length: 4 }, () => `<li class="done"><strong>${words(20)}</strong> <span class="muted">${words(40)}</span></li>`).join("")}</ol>`;
	if (kind < 0.8) return `<table><thead><tr><th>Task</th><th>State</th><th>Next</th></tr></thead><tbody>${Array.from({ length: 5 }, () => `<tr><th>${words(18)}</th><td class="good">Merged</td><td>${words(40)}</td></tr>`).join("")}</tbody></table>`;
	return `<div class="group pair"><div class="callout success"><strong>${words(16)}</strong><p>${words(120)}</p></div><div class="callout warning"><strong>${words(16)}</strong><p>${words(120)}</p></div></div>`;
};
const chart = () => JSON.stringify({ title: { text: "Synthetic builds per day" }, xAxis: { type: "category", data: ["Mon", "Tue", "Wed", "Thu", "Fri"] }, yAxis: { type: "value" }, series: [{ type: chance(0.5) ? "bar" : "line", data: Array.from({ length: 5 }, () => Math.floor(random() * 90)) }] });

const reply = () => {
	const parts: string[] = [];
	let left = quantile([96, 191, 410, 862, 1435, 3826]);
	while (left > 0) {
		const size = Math.min(left, 120 + Math.floor(random() * 380));
		parts.push(chance(0.18) ? Array.from({ length: 4 }, () => `- **${words(14)}** ${words(size / 4)}`).join("\n") : chance(0.08) ? `### ${words(28)}\n\n${words(size)}` : words(size));
		left -= size;
	}
	const block = (text: string) => parts.splice(Math.ceil(random() * parts.length), 0, text);
	if (chance(0.24)) block(`\`\`\`dev3\n${card()}\n\`\`\``);
	if (chance(0.045)) block(`\`\`\`dev3\n${Array.from({ length: chance(0.4) ? 3 : 1 }, media).join("\n")}\n\`\`\``);
	if (chance(0.015)) block(`\`\`\`echarts\n${chart()}\n\`\`\``);
	if (chance(0.008)) block("```mermaid\nflowchart LR\n  A[Read] --> B{Fits?}\n  B -->|yes| C[Show]\n  B -->|no| D[Page]\n  D --> C\n```");
	if (chance(0.03)) block(`\`\`\`${chance(0.6) ? "text" : "bash"}\n${Array.from({ length: 6 }, () => words(50)).join("\n")}\n\`\`\``);
	return parts.join("\n\n");
};
const peer = (n: number) => `<dev3-ai-message>\n<from-task><seq:${3000 + (n % 400)}></from-task>\n<from-title>${words(30)}</from-title>\n<subject>${words(36)}</subject>\n<reply-with>dev3 message --task seq:${3000 + (n % 400)} --subject "s" "reply"</reply-with>\n<message>\n${words(quantile([113, 402, 900, 1400, 2200, 4000]))}\n</message>\n</dev3-ai-message>`;

const sessionId = `dev3-${TASK}`;
const dir = join(home, "data", projectStorageKey(project.path), "harness", TASK);
mkdirSync(dir, { recursive: true });
const start = Date.now() - turns * 180_000;
let clock = start;
const lines: string[] = [JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date(start).toISOString(), cwd: worktree })];
const ledger: string[] = [];
let parent: string | null = null;
let count = 0;
const add = (type: string, fields: object) => {
	const id = (++count).toString(16).padStart(8, "0");
	clock += 4_000;
	lines.push(JSON.stringify({ type, id, parentId: parent, timestamp: new Date(clock).toISOString(), ...fields }));
	parent = id;
	return id;
};
const usage = { input: 100, output: 100, cacheRead: 0, cacheWrite: 0, totalTokens: 200, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
const assistant = (content: object[], stopReason: string) => add("message", { message: { role: "assistant", content, api: "openai-responses", provider: "openai", model: "synthetic-1", usage, stopReason, timestamp: clock, durationMs: 4000 } });

let human = 0;
const discussed: { id: string; quote: string }[] = [];
for (let turn = 0; turn < turns; turn++) {
	clock += 60_000;
	const runId = `00000000-0000-4000-8000-${turn.toString(16).padStart(12, "0")}`;
	ledger.push(JSON.stringify({ type: "run-start", runId, at: new Date(clock).toISOString(), pid: 1, instance: "seed", piVersion: "1.7.0" }));
	const text = chance(0.37) ? `Human message ${++human}. ${words(quantile([20, 45, 120, 260, 500, 1200]))}` : peer(turn);
	add("message", { message: { role: "user", content: [{ type: "text", text }], timestamp: clock } });
	const steps = quantile([0, 1, 2, 5, 9, 24]);
	for (let step = 0; step < steps; step++) {
		const content: object[] = [];
		if (chance(0.28)) content.push({ type: "thinking", thinking: words(300) });
		if (chance(0.07)) content.push({ type: "text", text: words(160) });
		const calls = chance(0.2) ? 3 : 1;
		const ids = Array.from({ length: calls }, (_, i) => `call-${count}-${i}`);
		for (const id of ids) content.push(chance(0.7) ? { type: "toolCall", id, name: "bash", arguments: { command: `echo ${words(60)}` } } : { type: "toolCall", id, name: "read", arguments: { path: `src/${words(8)}ts` } });
		assistant(content, "toolUse");
		for (const id of ids) add("message", { message: { role: "toolResult", toolCallId: id, toolName: "bash", content: [{ type: "text", text: words(quantile([120, 244, 497, 1890, 4630, 13763])) }], isError: chance(0.03), durationMs: 300, timestamp: clock } });
	}
	const answer = `Reply ${turn + 1}. ${reply()}`;
	const id = assistant([{ type: "text", text: answer }], "stop");
	if (turn > turns - 60 && turn % 9 === 0) discussed.push({ id, quote: answer.slice(0, 24) });
	if (turn % 180 === 179) add("compaction", { summary: words(400), firstKeptEntryId: id, tokensBefore: 120_000, fromHook: false });
	ledger.push(JSON.stringify({ type: "run-end", runId, at: new Date(clock).toISOString(), outcome: "settled", piVersion: "1.7.0", sessionHeaderVersion: 3 }));
}
for (const [i, { id, quote }] of discussed.entries())
	ledger.push(JSON.stringify({ type: "discussion-opened", at: new Date(clock).toISOString(), id: `d-0000000${i}`, anchor: { entryId: id, quote, before: "", after: "", nth: 0 }, anchorAt: new Date(clock).toISOString(), text: words(90), notice: `n-${i}` }));
writeFileSync(join(dir, `${new Date(start).toISOString().replace(/[:.]/g, "-")}_${sessionId}.jsonl`.replace(/^.*?_/, "2026-01-01T00-00-00-000Z_")), `${lines.join("\n")}\n`);
writeFileSync(join(dir, "runs.jsonl"), `${ledger.join("\n")}\n`);

const now = new Date().toISOString();
const task = (id: string, seq: number, title: string) => ({ id, seq, projectId: project.id, title, description: title, status: "review-by-user", baseBranch: "main", worktreePath: worktree, branchName: "main", groupId: null, variantIndex: null, agentId: "builtin-dev3", configId: "dev3-never-ask", createdAt: now, updatedAt: now, movedAt: now, labelIds: [], tmuxSocket: "dev3", history: [], movements: [], notes: [], titleEditedByUser: true });
writeFileSync(join(home, "data", projectStorageKey(project.path), "tasks.json"), JSON.stringify([task(TASK, 1, "Long synthetic chat"), task(TASK.replace(/1$/, "2"), 2, "Another chat")], null, 2));
const settings = join(home, "settings.json");
writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), experimentalOwnHarness: true }, null, 2));
console.log(JSON.stringify({ messages: count, megabytes: Math.round(lines.reduce((sum, line) => sum + line.length, 0) / 1e6), human, project: project.id, task: TASK }));
