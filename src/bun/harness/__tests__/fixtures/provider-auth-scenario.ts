/** The `provider-auth` contract scenario: the real host and worker on a fake ChatGPT that checks every token. */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { HarnessConversationEvent } from "../../../../shared/harness-conversation";
import { harnessTaskDataDir } from "../../../../shared/project-storage";
import { chunkPiVersion, type HarnessAccountWorker } from "../../account-worker";
import { HarnessConversations } from "../../conversation";
import { borrowedOf, noteBorrow } from "../../borrowed-codex";
import { readLedger } from "../../ledger";
import { openaiProfile, readProfiles } from "../../profile-store";
import { RENEWALS_FILE } from "../../renewal-lineage";
import { setOwnHarnessEnabled } from "../../../harness-visibility";
import { writePng } from "./png";
import { chatgptToken, type FakeCodexAuth, startFakeCodexAuth } from "./fake-codex-auth";

interface Env {
	workDir: string;
	worktree: string;
	chunkPath: string;
	spawnWorker(agentDir: string, env: Record<string, string>, workerPath: string): HarnessAccountWorker;
}

const MODEL = "gpt-6.2-sol";
const DAY = 86_400_000;
const STALE = chatgptToken("stale");
const FRESH = chatgptToken("fresh");

type Provider = "openai-codex" | "openai";

/** `only`: one case by name; every case otherwise. */
export async function providerAuthScenario(env: Env, only?: string): Promise<Record<string, unknown>> {
	setOwnHarnessEnabled(true);
	const out: Record<string, unknown> = {};
	/** Everything the host pushed or stored, in every case, searched for anything a credential is made of. */
	const leaks: string[] = [];
	let scanned = 0;

	/** One account on one fake, with as many host "windows" and workers as a case needs. */
	const world = (name: string, provider: Provider = "openai-codex") => {
		const chat = (id: string) => `${name}-${id}`;
		const fake = startFakeCodexAuth();
		const dir = join(env.workDir, `auth-${name}`);
		const agentDir = join(dir, "agent");
		const cwd = join(dir, "worktree");
		for (const path of [agentDir, cwd]) mkdirSync(path, { recursive: true });
		const authFile = join(agentDir, "auth.json");
		const store = (credential: unknown) => writeFileSync(authFile, JSON.stringify({ [provider]: credential }));
		const oauth = (access: string, refresh: string, expires = Date.now() + 9 * DAY) => ({ type: "oauth", access, refresh, expires, clientId: "client-1" });
		store(oauth(STALE, "refresh-1"));
		fake.exchanges.set("refresh-1", { access: FRESH, refresh: "refresh-2" });
		writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { [provider]: { baseUrl: provider === "openai" ? `${fake.origin}/v1` : `${fake.origin}/backend-api` } } }));
		const workers: HarnessAccountWorker[] = [];
		const spawn = () => {
			const worker = env.spawnWorker(agentDir, { CONTRACT_AUTH_ORIGIN: fake.origin }, resolve(import.meta.dirname, "auth-worker.ts"));
			workers.push(worker);
			return worker;
		};
		const project = { id: `p-${name}`, path: join(dir, "project") };
		const attention: unknown[] = [];
		const pushed: HarnessConversationEvent[][] = [];
		const host = (worker = spawn()) => {
			const pushes: HarnessConversationEvent[] = [];
			pushed.push(pushes);
			const conversations = new HarnessConversations({
				saveAccount: async () => {},
				dev3Home: join(dir, "home"),
				harnessAccounts: async () => ({ accounts: [{ id: "contract", label: "Work ChatGPT", signedIn: true }], activeId: "contract" }),
				defaultModel: () => ({ provider, id: MODEL }),
				account: async (id) => ({ id, agentDir }),
				worker: () => worker,
				push: (event) => void pushes.push(event),
				bundledPiVersion: () => chunkPiVersion(env.chunkPath),
				turnStatus: async (_ids, change) => void attention.push(change),
				reconcile: async () => {},
				liveTask: async (ids) => task(ids.taskId),
			});
			const until = async (what: string, happened: () => boolean) => {
				for (const deadline = performance.now() + 60_000; !happened(); await Bun.sleep(20)) if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
			};
			const task = (id: string) => ({ id, worktreePath: cwd, accountId: "contract" });
			const view = async (id: string) => {
				const { recovery, messages } = await conversations.conversation(project, task(id));
				const failed = messages.flatMap((message) => (message.role === "assistant" && message.error ? [{ failure: message.failure ?? null }] : []));
				return { recovery: recovery ?? null, users: messages.filter((message) => message.role === "user").length, failed };
			};
			const ended = async (id: string, runId: string) => {
				await until("the turn's end", () => pushes.some((push) => push.runId === runId && push.kind === "turn-ended"));
				const end = pushes.find((push) => push.runId === runId && push.kind === "turn-ended") as { outcome: string; error?: string; failure?: unknown } | undefined;
				const ledger = readLedger(harnessTaskDataDir(join(dir, "home"), project, id));
				const record = ledger.find((entry) => entry.type === "run-end" && entry.runId === runId) as { failure?: unknown; error?: string } | undefined;
				return { outcome: end?.outcome ?? "none", error: end?.error ?? null, failure: end?.failure ?? null, recorded: record?.failure ?? null };
			};
			// pi knows a chat by its id for the whole process, so no two cases may share one.
			return {
				pushes,
				view: (id: string) => view(chat(id)),
				send: async (id: string, text: string, images: { data: string; mimeType: string }[] = []) => ended(chat(id), (await conversations.send(project, task(chat(id)), text, { images })).runId),
				/** The way a task's first message and another agent's arrive. */
				deliver: async (name: string, text: string) => {
					const id = chat(name);
					conversations.enqueue(project, task(id), text);
					await until("the delivered turn's end", () => pushes.some((push) => push.taskId === id && push.kind === "turn-ended"));
					return ended(id, pushes.find((push) => push.taskId === id && push.kind === "turn-ended")?.runId ?? "");
				},
				retry: async (name: string) => {
					const id = chat(name);
					const before = pushes.length;
					const runId = (await conversations.conversation(project, task(id))).recovery?.runId ?? "";
					if (!(await conversations.retry(project, task(id), runId))) return null;
					await until("the retry's end", () => pushes.slice(before).some((push) => push.kind === "turn-ended"));
					return pushes.slice(before).flatMap((push) => (push.kind === "turn-ended" ? [push.outcome] : []))[0] ?? "none";
				},
			};
		};
		/** The calls since the last look, as `kind status token`, model listings apart. */
		const names = new Map([[STALE, "stale"], [FRESH, "fresh"]]);
		const label = (token: string) => names.get(token) ?? token;
		const calls = (kinds: (kind: string) => boolean = (kind) => kind !== "models") => fake.calls.splice(0).filter((call) => kinds(call.kind)).map((call) => `${call.kind} ${call.status} ${label(call.token)}`);
		const scan = () => {
			const home = join(dir, "home");
			const files = existsSync(home) ? readdirSync(home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()) : [];
			const texts = [["pushes", JSON.stringify(pushed)], ["attention", JSON.stringify(attention)], ...files.map((entry) => [entry.name, readFileSync(join(entry.parentPath, entry.name), "utf8")])];
			for (const [where, text] of texts) {
				scanned++;
				for (const secret of [STALE, FRESH, "refresh-1", "refresh-2", "refresh-9", "codex-refresh", "refresh_token", "invalid_grant"]) if (text.includes(secret)) leaks.push(`${name}: ${where} holds ${secret.slice(0, 13)}`);
			}
		};
		return { scan, dir, fake, workers, agentDir, cwd, store, oauth, host, spawn, calls, names, attention, stored: () => JSON.parse(readFileSync(authFile, "utf8"))[provider], effects: () => (existsSync(join(cwd, "effects.txt")) ? readFileSync(join(cwd, "effects.txt"), "utf8").trim().split("\n").length : 0), stop: async () => { for (const worker of workers) await worker.terminate(); fake.stop(); } };
	};
	const scenes: Promise<void>[] = [];
	/** Every case is an account, a fake and workers of its own, so they run side by side. */
	const scene = (name: string, run: (w: ReturnType<typeof world>) => Promise<unknown>, provider?: Provider) => void scenes.push(play(name, run, provider));
	const play = async (name: string, run: (w: ReturnType<typeof world>) => Promise<unknown>, provider?: Provider) => {
		if (only && only !== name) return;
		const w = world(name, provider);
		try {
			out[name] = await run(w);
		} catch (error) {
			out[name] = { threw: String((error as Error)?.stack ?? error) };
		} finally {
			await w.stop();
			w.scan();
		}
	};
	/** The account borrows the sign-in of a Codex in a folder of its own; dev3's own store is empty. */
	const borrows = (w: ReturnType<typeof world>) => {
		const home = join(w.dir, "codex");
		mkdirSync(home, { recursive: true });
		const file = join(home, "auth.json");
		const codexHas = (name: string, endsAt = Date.now() + 9 * DAY) => {
			const access = chatgptToken(name, "acc-1", "user-1", endsAt);
			w.names.set(access, name);
			writeFileSync(file, JSON.stringify({ auth_mode: "chatgpt", OPENAI_API_KEY: null, tokens: { access_token: access, refresh_token: "codex-refresh", account_id: "acc-1" } }));
			return access;
		};
		w.fake.exchanges.set("codex-refresh", { access: FRESH, refresh: "refresh-2" });
		writeFileSync(join(w.agentDir, "auth.json"), "{}");
		return { codexHas, start: () => noteBorrow(w.agentDir, home), bytes: () => readFileSync(file, "utf8"), stored: () => readdirSync(w.agentDir).map((name) => readFileSync(join(w.agentDir, name), "utf8")).join("\n") };
	};
	const refuseAlways = (fake: FakeCodexAuth) => fake.exchanges.clear();

	scene("early", async (w) => {
		const host = w.host();
		const first = await host.send("t", "hello");
		const calls = w.calls();
		const second = await host.send("t", "again");
		return { first, calls, second, after: w.calls(), view: await host.view("t"), rotated: w.stored().refresh };
	});
	scene("early-list", async (w) => {
		w.fake.openLists = false;
		const host = w.host();
		return { first: await host.send("t", "hello"), calls: w.calls(() => true) };
	});
	// Image generation's own renewal: the host reads auth.json after it.
	scene("renew-sign-in", async (w) => {
		const [a, b] = [w.spawn(), w.spawn()];
		const good = await a.renewSignIn("openai-codex");
		const untouched = w.calls();
		w.store(w.oauth(STALE, "refresh-1", Date.now() + 1_000));
		const ready = await Promise.all([a.renewSignIn("openai-codex"), b.renewSignIn("openai-codex")]);
		const renewed = { calls: w.calls(), access: w.names.get(w.stored().access), refresh: w.stored().refresh };
		w.store(w.oauth(STALE, "refresh-9", Date.now() - 1_000));
		return { good, untouched, ready, renewed, refused: await a.renewSignIn("openai-codex") };
	});
	scene("early-openai", async (w) => {
		const host = w.host();
		return { first: await host.send("t", "hello"), calls: w.calls(), view: await host.view("t"), renewalNamed: openaiProfile(readProfiles(w.agentDir), w.stored().access)?.email };
	}, "openai");
	scene("concurrent", async (w) => {
		const [a, b] = [w.host(), w.host()];
		const ends = await Promise.all([a.send("t1", "one"), a.send("t2", "two"), b.send("t3", "three"), b.send("t4", "tool")]);
		const calls = w.calls((kind) => kind === "token");
		return { outcomes: ends.map((end) => end.outcome), refreshes: calls, effects: w.effects(), rotated: w.stored().refresh };
	});
	// Tokens that name no account: only the noted renewal says the new one is the same sign-in.
	scene("two-workers", async (w) => {
		w.names.set("opaque-old", "old").set("opaque-new", "new");
		w.store(w.oauth("opaque-old", "refresh-1"));
		w.fake.exchanges.set("refresh-1", { access: "opaque-new", refresh: "refresh-2" });
		w.fake.rejectTogether = 2;
		const [a, b] = [w.host(), w.host()];
		const ends = await Promise.all([a.send("t1", "one"), b.send("t2", "two")]);
		const noted = readFileSync(join(w.agentDir, RENEWALS_FILE), "utf8");
		return { ends, calls: w.calls(), workers: w.workers.length, tokensInFile: ["opaque-old", "opaque-new", "refresh-1", "refresh-2"].filter((secret) => noted.includes(secret)) };
	}, "openai");
	scene("rotated-elsewhere", async (w) => {
		const host = w.host();
		w.fake.beforeReject = () => {
			w.fake.beforeReject = null;
			w.fake.accepted.add(FRESH);
			w.store(w.oauth(FRESH, "refresh-2"));
		};
		return { end: await host.send("t", "hello"), refreshes: w.calls((kind) => kind === "token") };
	});
	scene("refused", async (w) => {
		refuseAlways(w.fake);
		const host = w.host();
		const first = await host.send("t", "hello");
		const calls = w.calls();
		const view = await host.view("t");
		const reloaded = await w.host().view("t");
		const second = await host.send("t", "still there?");
		const again = w.calls();
		// The user signs in to the same account again, and presses Retry.
		w.fake.accepted.add(FRESH);
		w.store(w.oauth(FRESH, "refresh-9"));
		const retried = await host.retry("t");
		return { first, calls, view, reloaded, second, again, retried, afterRetry: w.calls(), last: await host.view("t"), attention: w.attention.filter((change) => (change as { kind: string }).kind === "ended") };
	});
	/** The two shapes of the reported incident: a delivered message, then one whose picture pi made smaller. */
	const signInAgain = (w: ReturnType<typeof world>) => {
		w.fake.accepted.add(FRESH);
		w.store(w.oauth(FRESH, "refresh-9"));
	};
	scene("delivered", async (w) => {
		refuseAlways(w.fake);
		const host = w.host();
		const first = await host.deliver("t", "hello");
		const view = await host.view("t");
		signInAgain(w);
		return { first, view, retried: await host.retry("t"), last: await host.view("t") };
	});
	scene("resized-image", async (w) => {
		refuseAlways(w.fake);
		const host = w.host();
		const file = join(w.cwd, "wide.png");
		writePng(file, 2_600);
		const first = await host.send("t", "look", [{ data: readFileSync(file).toString("base64"), mimeType: "image/png" }]);
		const view = await host.view("t");
		signInAgain(w);
		return { first, view, retried: await host.retry("t"), last: await host.view("t") };
	});
	scene("refresh-down", async (w) => {
		w.fake.tokenDown = 503;
		const host = w.host();
		const first = await host.send("t", "hello");
		const view = await host.view("t");
		w.fake.tokenDown = null;
		w.calls();
		return { first, view, retried: await host.retry("t"), refreshes: w.calls((kind) => kind === "token"), last: await host.view("t") };
	});
	scene("expired", async (w) => {
		w.store(w.oauth(STALE, "refresh-1", Date.now() - DAY));
		refuseAlways(w.fake);
		const host = w.host();
		return { first: await host.send("t", "hello"), calls: w.calls(), view: await host.view("t") };
	});
	scene("other-account", async (w) => {
		const other = chatgptToken("other", "acc-2", "user-2");
		w.names.set(other, "other");
		const host = w.host();
		w.fake.beforeReject = () => {
			w.fake.accepted.add(other);
			w.store(w.oauth(other, "refresh-other"));
		};
		return { first: await host.send("t", "hello"), calls: w.calls((kind) => kind === "websocket" || kind === "sse"), view: await host.view("t") };
	});
	scene("became-key", async (w) => {
		const host = w.host();
		w.names.set("sk-paid", "key");
		w.fake.beforeReject = () => {
			w.fake.accepted.add("sk-paid");
			w.store({ type: "api_key", key: "sk-paid" });
		};
		return { first: await host.send("t", "hello"), calls: w.calls((kind) => kind === "sse"), view: await host.view("t") };
	}, "openai");
	scene("rejected-key", async (w) => {
		w.store({ type: "api_key", key: "sk-dead" });
		const host = w.host();
		return { first: await host.send("t", "hello"), calls: w.calls(), view: await host.view("t") };
	}, "openai");
	scene("always-401", async (w) => {
		const host = w.host();
		w.fake.beforeReject = () => w.fake.accepted.clear();
		w.fake.exchanges.set("refresh-1", { access: chatgptToken("dud"), refresh: "refresh-2" });
		w.names.set(chatgptToken("dud"), "dud");
		const real = w.fake.accepted.add.bind(w.fake.accepted);
		w.fake.accepted.add = (token) => (token === chatgptToken("dud") ? w.fake.accepted : real(token));
		return { first: await host.send("t", "hello"), calls: w.calls(), view: await host.view("t") };
	});
	scene("borrowed", async (w) => {
		const codex = borrows(w);
		const host = w.host();
		w.fake.accepted.add(codex.codexHas("codex-1"));
		codex.start();
		const before = codex.bytes();
		const first = await host.send("t", "hello");
		const calls = w.calls();
		w.fake.accepted.clear();
		const refused = await host.send("t", "again");
		const refusedCalls = w.calls();
		const ended = borrowedOf(w.agentDir)?.state.endsAt ?? null;
		const untouched = codex.bytes() === before;
		// Codex renews its own sign-in: the kept message goes out on that.
		w.fake.accepted.add(codex.codexHas("codex-2"));
		const retried = await host.retry("t");
		const retriedCalls = w.calls();
		codex.codexHas("codex-3", Date.now() + 60_000);
		const expired = await host.send("t", "too late");
		const keptSecrets = [...w.names.keys(), "codex-refresh"].filter((secret) => codex.stored().includes(secret));
		return { first, calls, refused, refusedCalls, ended, untouched, retried, retriedCalls, expired, expiredCalls: w.calls(), view: await host.view("t"), keptSecrets };
	});
	scene("denied", async (w) => {
		w.fake.accepted.add(STALE);
		w.fake.deny = { status: 403, body: { error: { message: "Forbidden for authentication reasons", code: "forbidden" } } };
		const host = w.host();
		return { first: await host.send("t", "hello"), refreshes: w.calls((kind) => kind === "token"), view: await host.view("t") };
	});
	const resetsAt = Math.floor(Date.now() / 1000) + 7_200;
	scene("rate-limit", async (w) => {
		w.fake.accepted.add(STALE);
		w.fake.deny = { status: 429, body: { error: { message: "Too many requests", code: "rate_limit_exceeded" } }, headers: { "Retry-After": "900" } };
		const host = w.host();
		return { first: await host.send("t", "hello"), calls: w.calls(), view: await host.view("t") };
	});
	scene("usage-limit", async (w) => {
		w.fake.accepted.add(STALE);
		w.fake.deny = { status: 429, body: { error: { message: "The usage limit has been reached", type: "usage_limit_reached", plan_type: "Plus", resets_at: resetsAt } } };
		const host = w.host();
		return { first: await host.send("t", "hello"), view: await host.view("t"), resetsAt: new Date(resetsAt * 1000).toISOString() };
	});
	scene("partial", async (w) => {
		w.fake.accepted.add(STALE);
		const host = w.host();
		return { first: await host.send("t", "partial-401"), calls: w.calls(), view: await host.view("t"), retried: await host.retry("t") };
	});
	scene("after-tool", async (w) => {
		w.fake.accepted.add(STALE);
		const host = w.host();
		return { first: await host.send("t", "tool-late-401"), effects: w.effects(), calls: w.calls(), view: await host.view("t") };
	});
	scene("models", async (w) => {
		w.fake.openLists = false;
		const worker = w.spawn();
		const listed = await worker.models();
		const calls = w.calls(() => true);
		return { calls, unconfirmed: listed.filter((model) => model.unconfirmed).length, count: listed.length };
	});
	scene("models-after-sign-in", async (w) => {
		w.fake.openLists = false;
		refuseAlways(w.fake);
		const worker = w.spawn();
		const before = (await worker.models()).filter((model) => model.unconfirmed).length;
		const first = w.calls(() => true);
		await worker.models();
		const backedOff = w.calls(() => true);
		w.fake.accepted.add(FRESH);
		w.store(w.oauth(FRESH, "refresh-9"));
		const after = (await worker.models()).filter((model) => model.unconfirmed).length;
		return { before, first, backedOff, after, asked: w.calls(() => true) };
	});
	await Promise.all(scenes);
	return { ...out, leaks: { found: leaks, scanned } };
}
