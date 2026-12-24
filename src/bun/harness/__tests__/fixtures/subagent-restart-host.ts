/**
 * One dev3 host process of the `subagent-restart` contract scenario: `bun subagent-restart-host.ts <chunk> <workDir> <phase>`.
 * One reply delegates {@link BATCHES}; planned restarts (an app update) land after the batches in {@link RESTART_AFTER},
 * so it goes on under the same run id in a new process with a new worker. `same-build` runs the same reply unbroken.
 */
import "./exit-with-parent";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { dev3ConfigId, DEV3_MODE_NEVER_ASK } from "../../../../shared/dev3-agent";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { RestartGate } from "../../../restart-gate";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { chunkPiVersion, HarnessAccountWorker } from "../../account-worker";
import { type ConversationDeps, HarnessConversations } from "../../conversation";
import { harnessSessionId, readLedger } from "../../ledger";
import { markDev3HostThread } from "../../lock";
import { subagentState } from "../../subagent-state";
import { subagentOpening } from "../../subagents";
import { FIXED_ROUTE, fixedRoutes } from "./fixed-routes";
import { findHarnessSessionFile } from "../../transcript";
import { fakeModelsJson, startFakeOpenAI } from "./fake-openai";

const BATCHES = [4, 4, 4, 2, 4, 4, 1, 1, 4, 4];
const RESTART_AFTER = [3, 7];
const NEXT_MESSAGE = "Delegate once more.";

const [chunkPath, workDir, phase] = process.argv.slice(2);
const dev3Home = join(workDir, "home", ".dev3.0");
if (process.env.DEV3_HOME !== dev3Home || process.env.HOME !== join(workDir, "home")) throw new Error("run with the scenario's own HOME and DEV3_HOME");
markDev3HostThread();
setOwnHarnessEnabled(true);

const agentDir = join(workDir, "restart-agent");
const worktree = join(workDir, "worktree");
mkdirSync(agentDir, { recursive: true });
const restarts = phase === "work" || phase === "first-update";
const gate = new RestartGate();
const restarting = Promise.withResolvers<void>();
const fake = startFakeOpenAI({
	bashReply: async (_, messages) => {
		const prompt = messages.map((message) => message.role === "user" && !message.text.startsWith("[dev3")).lastIndexOf(true);
		const batch = messages.slice(prompt + 1).filter((message) => message.role === "assistant").length;
		const sizes = messages[prompt].text.includes(NEXT_MESSAGE) ? [4] : BATCHES;
		if (batch >= sizes.length) return { text: "all delegated" };
		if (restarts && sizes === BATCHES && RESTART_AFTER.includes(batch)) {
			gate.requestRestart({ source: "update", async perform() {
				restarting.resolve();
				return { restarting: true };
			} });
		}
		return { calls: Array.from({ length: sizes[batch] }, (_unused, index) => ({ name: "subagent", args: { task: `batch ${batch} child ${index}`, label: `${batch}/${index}`, role: "worker" } })) };
	},
});
writeFileSync(join(agentDir, "models.json"), fakeModelsJson(fake.baseUrl));
writeFileSync(join(agentDir, "auth.json"), "{}");

const model = { provider: "fake", id: "fake-bash" };
const project = { id: "project", path: join(workDir, "project"), projectTrusted: true };
const task = {
	id: phase === "same-build" ? "unbroken" : "updated", worktreePath: worktree, foreignCode: false, projectTrusted: true,
	accountId: "contract", accountLabel: "Contract", configId: dev3ConfigId(DEV3_MODE_NEVER_ASK, model),
};
let ended = Promise.withResolvers<string>();
const started: string[] = [];
const worker = new HarnessAccountWorker({
	accountId: task.accountId, agentDir, chunkPath,
	quickjsWasmPath: join(dirname(chunkPath), "quickjs.wasm"),
	workerPath: resolve(import.meta.dir, "../../../workers/harness-worker.ts"),
});
const deps: ConversationDeps = {
	restartGate: gate, dev3Home,
	harnessAccounts: async () => ({ accounts: [{ id: task.accountId, label: "Contract", email: null, signedIn: true }], activeId: null }),
	defaultModel: () => model,
	account: async (id) => ({ id, agentDir }),
	worker: () => worker,
	// The last single one runs on another model, as the report's did.
	subagentRoutes: {
		chat: () => fixedRoutes(async () => worker, { prepare: async ({ label }) => ({ ok: true, images: [], route: { ...FIXED_ROUTE, model: { provider: "fake", id: label.startsWith("7/") ? "fake-reasoning" : "fake-text" } } }) }),
		userSpoke: () => {},
	},
	push: (event) => {
		if (event.kind === "subagent-started") started.push(event.subagentId);
		if (event.kind === "turn-ended") ended.resolve(event.error ?? event.outcome);
	},
	bundledPiVersion: () => chunkPiVersion(chunkPath),
	turnStatus: async () => {}, reconcile: async () => {},
	liveTask: async ({ taskId }) => (taskId === task.id ? task : null),
};
const conversations = new HarnessConversations(deps);
const dir = harnessTaskDataDir(dev3Home, project, task.id);

const timeout = setTimeout(() => {
	console.error(`timed out in ${phase}: ${JSON.stringify(gate.state())}, ${fake.requests.length} requests`);
	process.exit(1);
}, 90_000);

let outcome = "restarting";
let next: string | null = null;
if (phase === "work" || phase === "same-build") await conversations.send(project, task, "Delegate everything.");
else if (!(await conversations.recoverAtBoot(project, task))) throw new Error("the planned restart did not resume");
if (restarts) await restarting.promise;
else {
	outcome = await ended.promise;
	ended = Promise.withResolvers<string>();
	await conversations.send(project, task, NEXT_MESSAGE);
	next = await ended.promise;
}

// Their results come after the reply that started them, each with a turn of its own if need be.
const untold = () => { const { children, notices } = subagentState(readLedger(dir)); return notices.length + children.filter((child) => !child.end).length; };
const deadline = performance.now() + 120_000;
while (!restarts && (untold() > 0 || gate.working() > 0)) {
	if (performance.now() > deadline) throw new Error("the subagents' results never came back");
	await Bun.sleep(20);
}

const session = findHarnessSessionFile(dir, harnessSessionId(task.id, readLedger(dir)));
const stored = readFileSync(session!, "utf8");
const children = join(dir, "subagents");
const files = existsSync(children) ? readdirSync(children).filter((name) => name.endsWith(".jsonl")).sort() : [];
/** Every subagent the ledger holds, in launch order, and how often the agent was told of each. */
const results = subagentState(readLedger(dir)).children.map(({ id, handle, label, end }) => ({
	id, label, outcome: end?.details.outcome, error: end?.details.error ?? null, file: end?.details.sessionFile ?? null,
	told: stored.split("\n").filter((line) => line.includes('"role":"user"')).join("\n").split(subagentOpening(handle)).length - 1,
}));
let stats = await worker.stats();
for (let attempt = 0; attempt < 20 && !restarts && stats.liveSessions > 0; attempt++) {
	await Bun.sleep(200);
	stats = await worker.stats();
}
writeFileSync(join(workDir, `${phase}.json`), JSON.stringify({
	outcome, next, results, started,
	runs: readLedger(dir).filter((record) => record.type === "run-start").length,
	digests: Object.fromEntries(files.map((name) => [name, createHash("sha256").update(readFileSync(join(children, name))).digest("hex")])),
	childRequests: fake.requests.filter((request) => request.model !== "fake-bash").length,
	liveSessions: stats.liveSessions,
}));
clearTimeout(timeout);
fake.stop();
// A paused turn dies with its process, as it does in an update.
if (!restarts) await worker.terminate();
process.exit(0);
