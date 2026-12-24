/**
 * Image generation end to end, offline: the real harness worker and pi chunk, a scripted Claude parent, synthetic accounts in a
 * scratch home and a mock Images service, all on 127.0.0.1.
 *
 *   bun image-gen-driver.ts <chunkPath> <workDir>   → <workDir>/result.json (with HOME=<workDir>/home)
 *
 * With `<crash scenario> <images url> <send|recover>` it is one dev3 process of that scenario.
 */
import { spawn } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEV3_MODE_ASK_CHANGES, DEV3_MODE_NEVER_ASK, dev3ConfigId } from "../../../../shared/dev3-agent";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { chunkPiVersion, HarnessAccountWorker } from "../../account-worker";
import { createHarnessAccountDir, harnessAccountDir, listHarnessAccounts, registerHarnessAccount } from "../../accounts";
import { HarnessConversations } from "../../conversation";
import { imageGenAccounts, imageGenSignIn } from "../../image-gen-accounts";
import { ImageGenService } from "../../image-gen-service";
import { changeImageGenSetting, imageGenSettingFile, readImageGenSetting } from "../../image-gen-setting-store";
import { readImageGenJournal } from "../../image-gen-store";
import { markDev3HostThread } from "../../lock";
import { startScriptedClaude, steps } from "./fake-claude-steps";
import { fixedRoutes } from "./fixed-routes";
import { METADATA_MARK, startFakeImages } from "./fake-images";
import { picturePng } from "./png";

const [chunkPath, workDir, crashScenario, crashUrl, crashPhase] = process.argv.slice(2);
const home = join(workDir, "home");
if (process.env.HOME !== home) throw new Error(`run with HOME=${home}`);
const dev3Home = join(home, ".dev3.0");
const accountsRoot = join(dev3Home, "harness-accounts");
const settingFile = imageGenSettingFile(dev3Home);
const worktree = join(workDir, "worktree");
const project = { id: "p-image", path: join(workDir, "project") };
const CLAUDE = { provider: "anthropic", id: "claude-opus-5-6" };
const BLIND = { provider: "blind", id: "blind-claude" };
for (const dir of [accountsRoot, worktree, project.path]) mkdirSync(dir, { recursive: true });
markDev3HostThread();
setOwnHarnessEnabled(true);

/** A synthetic ChatGPT token: the real one's shape, no real issuer, no signature. */
const token = (plan: string, email: string) =>
	`eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ iss: "synthetic", "https://api.openai.com/auth": { chatgpt_plan_type: plan, chatgpt_account_id: `synthetic-account-${plan}` }, "https://api.openai.com/profile": { email } })).toString("base64url")}.synthetic-secret-${plan}`;
const PLUS = token("plus", "synthetic-plus@example.test");

async function waitFor(condition: () => boolean, what: string, timeoutMs = 30_000): Promise<void> {
	const deadline = performance.now() + timeoutMs;
	while (!condition()) {
		if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(10);
	}
}

/** One dev3 process: closing it and opening another is a restart. */
function openHost(baseUrl: string, options: { timeoutMs?: number; afterCall?: () => void } = {}) {
	const claudeId = listHarnessAccounts(accountsRoot).accounts.find((account) => account.label === "Claude")?.id as string;
	const agentDir = harnessAccountDir(accountsRoot, claudeId);
	const worker = new HarnessAccountWorker({ accountId: claudeId, agentDir, chunkPath, workerPath: resolve(import.meta.dir, "../../../workers/harness-worker.ts") });
	/** Every message between the host and the worker, either way: what a worker could ever have seen. */
	const wire: string[] = [];
	const raw = (worker as unknown as { worker: { postMessage(message: unknown): void; on(event: "message", listener: (message: unknown) => void): void } }).worker;
	const post = raw.postMessage.bind(raw);
	raw.postMessage = (message) => {
		wire.push(JSON.stringify(message));
		post(message);
	};
	raw.on("message", (message) => wire.push(JSON.stringify(message)));
	const service = new ImageGenService({
		baseUrl,
		dev3Home,
		timeoutMs: options.timeoutMs,
		setting: async () => readImageGenSetting(settingFile),
		changeSetting: (change) => changeImageGenSetting(settingFile, change),
		accounts: async () => imageGenAccounts(accountsRoot),
		signIn: async (id) => imageGenSignIn(accountsRoot, id),
	});
	const pushes: HarnessConversationEvent[] = [];
	const taskFor = (id: string, mode: typeof DEV3_MODE_NEVER_ASK | typeof DEV3_MODE_ASK_CHANGES = DEV3_MODE_NEVER_ASK, model = CLAUDE, foreignCode = false) => {
		const task = { id, worktreePath: worktree, foreignCode, projectTrusted: true, accountId: claudeId, accountLabel: "Claude", configId: dev3ConfigId(mode, model) };
		tasks.set(id, task);
		return task;
	};
	const tasks = new Map<string, { id: string; worktreePath: string; foreignCode: boolean; projectTrusted: boolean; accountId: string; accountLabel: string; configId: string }>();
	const conversations = new HarnessConversations({
		dev3Home,
		harnessAccounts: async () => ({ accounts: [{ id: claudeId, label: "Claude", email: null, signedIn: true }], activeId: null }),
		defaultModel: () => CLAUDE,
		account: async (id) => ({ id, agentDir }),
		worker: () => worker,
		subagentRoutes: { chat: () => fixedRoutes(async () => worker, {}, { accountId: claudeId, accountLabel: "Claude", model: CLAUDE }), userSpoke: () => {} },
		push: (event) => pushes.push(event),
		bundledPiVersion: () => chunkPiVersion(chunkPath),
		turnStatus: async () => {},
		reconcile: async () => {},
		liveTask: async (ids) => tasks.get(ids.taskId) ?? null,
		liveConfirmMs: 20_000,
		imageGen: (ids) => {
			const inner = service.host(ids);
			return {
				...inner,
				call: async (...args) => {
					const reply = await inner.call(...args);
					options.afterCall?.();
					return reply;
				},
			};
		},
	});
	const ended = (runId: string) => pushes.find((push) => push.runId === runId && push.kind === "turn-ended") as Extract<HarnessConversationEvent, { kind: "turn-ended" }> | undefined;
	const send = async (task: ReturnType<typeof taskFor>, text: string, images?: { data: string; mimeType: "image/png" }[]) => {
		const { runId } = await conversations.send(project, task, text, images ? { images } : undefined);
		await waitFor(() => !!ended(runId), `the end of ${task.id}`);
		return { outcome: ended(runId)?.outcome, error: ended(runId)?.error };
	};
	/** What each `image_gen` card of the task was given. */
	const cards = (taskId: string) =>
		pushes.flatMap((push) =>
			push.taskId === taskId && (push.kind === "tool-ended" || push.kind === "subagent-tool-ended") && push.result.imageGen
				? [{ isError: push.result.isError, text: push.result.text, imageGen: push.result.imageGen, ...(push.result.userAborted ? { userAborted: true } : {}) }]
				: [],
		);
	return { wire, service, conversations, pushes, taskFor, send, ended, cards, dir: (taskId: string) => harnessTaskDataDir(dev3Home, project, taskId), close: () => worker.terminate() };
}

const draw = (prompt: string, images?: string[], transparentBackground?: unknown) => ({ name: "image_gen", input: { prompt, ...(images ? { images } : {}), ...(transparentBackground !== undefined ? { transparentBackground } : {}) } });

if (crashScenario) {
	const host = openHost(crashUrl, { afterCall: () => crashScenario === "crash-stored" && crashPhase === "send" && process.kill(process.pid, "SIGKILL") });
	const task = host.taskFor(crashScenario);
	if (crashPhase === "send") {
		await host.send(task, steps("draw it", [draw(crashScenario === "crash-sent" ? "a lighthouse [slow]" : "a lighthouse at noon")]));
		throw new Error("the host outlived its kill");
	}
	const continued = await host.conversations.recoverAtBoot(project, task);
	if (continued) await waitFor(() => host.pushes.some((push) => push.kind === "turn-ended"), "the continuation");
	writeFileSync(join(workDir, `${crashScenario}.json`), JSON.stringify({ continued, cards: host.cards(crashScenario), journal: readImageGenJournal(host.dir(crashScenario)).map(({ state, runId }) => ({ state, runId })) }));
	await host.close();
	process.exit(0);
}

const claude = startScriptedClaude();
const images = await startFakeImages({ bearer: PLUS, accountId: "synthetic-account-plus" });
const account = (label: string, auth: unknown, models?: unknown) => {
	const id = createHarnessAccountDir(accountsRoot);
	writeFileSync(join(harnessAccountDir(accountsRoot, id), "auth.json"), JSON.stringify(auth));
	if (models) writeFileSync(join(harnessAccountDir(accountsRoot, id), "models.json"), JSON.stringify(models));
	registerHarnessAccount(id, label, accountsRoot);
	return id;
};
const later = Date.now() + 86_400_000;
account("Claude", { anthropic: { type: "api_key", key: "sk-ant-synthetic" } }, {
	providers: { anthropic: { baseUrl: claude.baseUrl }, blind: { baseUrl: claude.baseUrl, api: "anthropic-messages", apiKey: "synthetic", models: [{ id: BLIND.id, contextWindow: 128_000, input: ["text"] }] } },
});
const free = account("ChatGPT Free", { "openai-codex": { type: "oauth", access: token("free", "synthetic-free@example.test"), refresh: "synthetic", expires: later } });
const apiKey = account("OpenAI key", { openai: { type: "api_key", key: "sk-synthetic-paid" } });
// `openai` signed in with ChatGPT: a token for the OpenAI API, usable in a chat and never here.
const platform = account("OpenAI sign-in", { openai: { type: "oauth", access: token("pro", "synthetic-api@example.test"), refresh: "synthetic", expires: later } });
const plusAuth = JSON.stringify({ "openai-codex": { type: "oauth", access: PLUS, refresh: "synthetic-refresh", expires: later } });
const plus = account("ChatGPT Plus", JSON.parse(plusAuth));
const work = account("ChatGPT Work", { "openai-codex": { type: "oauth", access: token("team", "synthetic-work@example.test"), refresh: "synthetic", expires: later } });
const plusAuthFile = join(harnessAccountDir(accountsRoot, plus), "auth.json");

for (const name of ["one.png", "two.png", "three.png", "four.png", "five.png", "six.png"]) writeFileSync(join(worktree, name), picturePng(64 + name.length, 48, "new"));
writeFileSync(join(worktree, "notes.txt"), "not an image");
writeFileSync(join(workDir, "outside.png"), picturePng(32, 32, "new"));
symlinkSync(join(workDir, "outside.png"), join(worktree, "link.png"));

const started = performance.now();
let host = openHost(images.baseUrl);
const trace: Record<string, unknown>[] = [];

/** Runs one scenario and keeps what crossed each border meanwhile. */
async function scenario(name: string, run: () => Promise<Record<string, unknown>>): Promise<void> {
	const [from, asked] = [images.calls.length, claude.requests.length];
	const since = performance.now();
	const outcome = await run();
	const ms = Math.round(performance.now() - since);
	const posts = images.calls.slice(from).map(({ path, headers, body, aborted }) => ({
		path, aborted, userAgent: headers["user-agent"], originator: headers.originator, turnId: headers["x-codex-image-turn-id"], contentType: headers["content-type"], headerNames: Object.keys(headers).sort(),
		body: { ...body, ...(body.images ? { images: body.images.map(({ image_url }) => `${image_url.slice(0, 22)}… (${image_url.length} chars)`) } : {}) },
	}));
	const toModel = claude.requests.slice(asked).map((request) => ({ model: request.model, offered: request.tools.includes("image_gen"), results: request.results }));
	trace.push({ scenario: name, ms, posts, toModel, ...outcome });
}
const simple = (id: string, calls: ReturnType<typeof draw>[], options: { model?: typeof CLAUDE; foreign?: boolean; attach?: boolean } = {}) =>
	scenario(id, async () => {
		const task = host.taskFor(id, DEV3_MODE_NEVER_ASK, options.model, options.foreign);
		const turn = await host.send(task, steps("please", calls), options.attach ? [{ data: picturePng(40, 40, "edit").toString("base64"), mimeType: "image/png" }] : undefined);
		return { turn, cards: host.cards(id) };
	});
const imageOf = (id: string) => (host.cards(id)[0].imageGen as { image: { id: string } }).image.id;
const outcomeOf = (runId: string) => host.ended(runId)?.outcome;

try {
	// ---- the setting
	const stored = () => readImageGenSetting(settingFile) ?? null;
	const settings: Record<string, unknown> = { ids: { plus, free, apiKey, work, platform }, fresh: await host.service.view(), storedFresh: stored() };
	const workAuthFile = join(harnessAccountDir(accountsRoot, work), "auth.json");
	const workAuth = readFileSync(workAuthFile, "utf8");
	for (const file of [plusAuthFile, workAuthFile]) writeFileSync(file, "{}");
	settings.nobody = await host.service.view();
	await simple("no-account", [draw("must not run")]);
	writeFileSync(plusAuthFile, plusAuth);
	writeFileSync(workAuthFile, workAuth);
	await simple("by-default", [draw("a first lighthouse")]);
	settings.storedByFirst = stored();
	await host.service.change({ enabled: false, accountId: null });
	settings.storedOff = stored();
	await simple("off", [draw("must not run")]);
	rmSync(settingFile);
	const refused = (accountId: string) => host.service.change({ enabled: true, accountId }).then(() => "accepted", (error: Error) => error.message);
	settings.freeRefused = await refused(free);
	settings.apiKeyRefused = await refused(apiKey);
	settings.platformRefused = await refused(platform);
	settings.enabled = await host.service.change({ enabled: true, accountId: plus });

	// ---- success, edits, sources that are refused
	await simple("generate", [draw("a lighthouse at dusk")]);
	await simple("text-only-parent", [draw("a lighthouse at dawn")], { model: BLIND });
	await simple("edit-one", [draw("add a sun", ["one.png"])]);
	await simple("edit-five", [draw("combine these", ["one.png", "two.png", "three.png", "four.png", "five.png"])]);
	await simple("edit-attachment", [draw("add a sun to my picture", ["attachment:1"])], { attach: true });
	await scenario("edit-generated", async () => {
		const task = host.taskFor("edit-generated");
		await host.send(task, steps("first", [draw("a bridge")]));
		return { turn: await host.send(task, steps("now edit it", [draw("add a sun", [imageOf(task.id)])])), cards: host.cards(task.id) };
	});
	await simple("refused-sources", [
		draw("six", ["one.png", "two.png", "three.png", "four.png", "five.png", "six.png"]), draw("none", []), draw("outside", ["../outside.png"]), draw("absolute", [join(workDir, "outside.png")]), draw("symlink", ["link.png"]),
		draw("text file", ["notes.txt"]), draw("missing", ["gone.png"]), draw("another chat's image", [imageOf("generate")]), draw("no attachment", ["attachment:1"]),
	]);

	await simple("invalid-background", [null, "true", 1].map((value) => draw("paint a blue whale", undefined, value)));
	await simple("transparent", [draw("a paper boat", undefined, true)]);

	// ---- failures: one request each
	for (const kind of ["500", "limit", "reject", "empty", "text", "redirect", "drop", "cut"]) await simple(`failure-${kind}`, [draw(`a storm [${kind}]`)]);
	await simple("same-turn-repeat", [draw("a storm again [500]"), draw("a storm again [500]")]);
	await scenario("lost-then-asked-again", async () => {
		const task = host.taskFor("lost");
		await host.send(task, steps("draw", [draw("lost at sea [drop]")]));
		return { turn: await host.send(task, steps("again please", [draw("lost at sea [drop]")])), cards: host.cards(task.id) };
	});
	await scenario("same-words-new-wish", async () => {
		const task = host.taskFor("wish");
		await host.send(task, steps("one", [draw("a fox")]));
		return { turn: await host.send(task, steps("another one", [draw("a fox")])), cards: host.cards(task.id) };
	});

	// ---- the user stops it
	const stopped = (id: string, prompt: string, stop: (runId: string) => Promise<unknown>) =>
		scenario(id, async () => {
			const task = host.taskFor(id);
			const from = images.calls.length;
			const { runId } = await host.conversations.send(project, task, steps("draw", [draw(prompt)]));
			await waitFor(() => images.calls.length > from, "the request");
			const answer = await stop(runId);
			await waitFor(() => !!outcomeOf(runId) && images.calls[from].aborted && readImageGenJournal(host.dir(id))[0]?.state === "failed", "the stop");
			return { answer, outcome: outcomeOf(runId), cards: host.cards(id), journal: readImageGenJournal(host.dir(id)).map((record) => ("reason" in record ? record.reason : record.state)) };
		});
	await stopped("abort-call", "a slow river [slow]", (runId) => {
		const call = host.pushes.find((push) => push.runId === runId && push.kind === "tool-started") as { toolCallId: string };
		return host.conversations.abortToolCall("abort-call", runId, call.toolCallId);
	});
	await stopped("stop-turn", "a slow glacier [slow]", async () => host.conversations.abort("stop-turn"));

	// ---- who may use it
	const delegated = (role: "worker" | "scout") =>
		scenario(role, async () => {
			const task = host.taskFor(role);
			const from = claude.requests.length;
			const turn = await host.send(task, steps("delegate", [{ name: "subagent", input: { task: steps("draw for me", [draw(`a ${role}'s lighthouse`)]), role, label: "Helper" } }]));
			await waitFor(() => host.pushes.some((push) => push.taskId === role && push.kind === "subagent-ended"), "the subagent");
			await waitFor(() => host.pushes.filter((push) => push.taskId === role && push.kind === "turn-ended").length > 1, "its result");
			return { turn, cards: host.cards(role), childTools: claude.requests.slice(from).filter((request) => !request.tools.includes("subagent")).map((request) => request.tools)[0] };
		});
	await delegated("worker");
	await delegated("scout");
	// No call: somebody else's code asks about every tool, and nobody answers here.
	await simple("foreign-code", [], { foreign: true });

	// ---- the user's permissions still hold
	await scenario("ask-mode", async () => {
		const task = host.taskFor("ask-mode", DEV3_MODE_ASK_CHANGES);
		const from = images.calls.length;
		const { runId } = await host.conversations.send(project, task, steps("draw", [draw("an approved lighthouse"), draw("a declined lighthouse")]));
		const asked = () => host.pushes.flatMap((push) => (push.taskId === task.id && push.kind === "approval" && push.approval ? [push.approval] : []));
		const decide = async (prompt: string, run: boolean) => {
			const find = () => asked().find((approval) => JSON.stringify(approval).includes(prompt));
			await waitFor(() => !!find(), "the question");
			const { parkedAt, calls } = find() as NonNullable<ReturnType<typeof find>>;
			const postsBefore = images.calls.length - from;
			await host.conversations.decide(project, task, { parkedAt, argsHashes: calls.map((call) => call.argsHash) }, run);
			return { postsBefore, asked: calls.map((call) => call.name) };
		};
		const decisions = [await decide("an approved lighthouse", true), await decide("a declined lighthouse", false)];
		await waitFor(() => !!outcomeOf(runId), "the end");
		return { decisions, cards: host.cards(task.id) };
	});

	// ---- the account goes away: nothing takes its place
	writeFileSync(plusAuthFile, "{}");
	settings.signedOut = await host.service.view();
	await simple("account-gone", [draw("a lighthouse for nobody")]);
	writeFileSync(plusAuthFile, plusAuth);

	// ---- the pick survives a restart; a timeout is one request
	const before = host;
	await before.close();
	host = openHost(images.baseUrl, { timeoutMs: 700 });
	settings.afterRestart = await host.service.view();
	await simple("timeout", [draw("a patient tree [slow]"), draw("a patient tree [slow]")]);

	// ---- dev3 dies in the middle: nothing is sent twice
	const crash = (name: string) =>
		scenario(name, async () => {
			const from = images.calls.length;
			const phase = (step: string) => {
				const child = spawn(process.execPath, [import.meta.path, chunkPath, workDir, name, images.baseUrl, step], { cwd: workDir, env: process.env, stdio: ["ignore", "inherit", "inherit"] });
				return { child, exit: new Promise<{ code: number | null; signal: string | null }>((done) => child.on("close", (code, signal) => done({ code, signal }))) };
			};
			const first = phase("send");
			if (name === "crash-sent") {
				await waitFor(() => images.calls.length > from, "the request");
				first.child.kill("SIGKILL");
			}
			const died = await first.exit;
			const recovered = await phase("recover").exit;
			return { died: died.signal, recovered: recovered.code, ...(JSON.parse(readFileSync(join(workDir, `${name}.json`), "utf8")) as object) };
		});
	await crash("crash-sent");
	await crash("crash-stored");

	// ---- nothing outside the host ever holds the sign-in
	const wire = [...before.wire, ...host.wire];
	const pushes = [...before.pushes, ...host.pushes];
	const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]));
	const holds = (text: string) => [PLUS, "synthetic-secret-plus", "synthetic-refresh", "synthetic-account-plus"].some((secret) => text.includes(secret));
	const library = files(join(dev3Home, "media"));
	const lifecycle = (taskId: string) => pushes.flatMap((push) => (push.taskId === taskId && (push.kind === "tool-started" || push.kind === "tool-ended") ? [`${push.kind} ${push.toolCallId}`] : []));
	const generateRun = pushes.find((push) => push.taskId === "generate" && push.kind === "tool-started")?.runId;
	const messages: Record<string, unknown> = {};
	for (const id of ["generate", "edit-five", "failure-limit", "failure-drop", "abort-call", "wish"]) messages[id] = (await host.conversations.conversation(project, host.taskFor(id))).messages;
	writeFileSync(join(workDir, "result.json"), JSON.stringify({
		ms: Math.round(performance.now() - started),
		posts: images.calls.length,
		settings,
		trace,
		leaks: {
			workerMessages: wire.filter(holds).length,
			pushes: pushes.filter((push) => holds(JSON.stringify(push))).length,
			modelRequests: claude.requests.filter((request) => holds(request.raw)).length,
			files: files(dev3Home).filter((file) => !file.startsWith(accountsRoot) && holds(readFileSync(file, "latin1"))),
		},
		// The service's metadata and request id stay in the host's files.
		hostOnly: [METADATA_MARK, "req_synthetic_"].map((mark) => [...wire, ...pushes.map((push) => JSON.stringify(push)), ...claude.requests.map((request) => request.raw)].filter((text) => text.includes(mark)).length),
		lifecycle: { generate: lifecycle("generate"), "failure-500": lifecycle("failure-500") },
		generateRun,
		cutRequestId: readImageGenJournal(host.dir("failure-cut")).map((record) => ("requestId" in record ? record.requestId : null)),
		checked: { workerMessages: wire.length, pushes: pushes.length, modelRequests: claude.requests.length, files: files(dev3Home).length },
		// The control: the same search finds the token where it belongs.
		control: { accountFile: holds(readFileSync(plusAuthFile, "utf8")), imagesRequests: images.calls.filter((call) => holds(call.headers.authorization)).length },
		library: library.map((file) => file.slice(dev3Home.length + 1)),
		sidecar: JSON.parse(readFileSync(library.find((file) => file.endsWith(".json")) as string, "utf8")),
		messages,
		worktree: readdirSync(worktree).sort(),
	}, null, 2));
	await host.close();
} catch (error) {
	writeFileSync(join(workDir, "failed.json"), JSON.stringify({ trace, pushes: host.pushes.slice(-40), calls: images.calls.slice(-2).map(({ path, aborted }) => ({ path, aborted })), last: claude.requests[claude.requests.length - 1]?.results }, null, 1));
	throw error;
} finally {
	claude.stop();
	images.stop();
}
process.exit(0);
